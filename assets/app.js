// =====================================================================
// Expertos Laborales Abogados — Sistema de Gestión de Litigios Laborales
// Marco legal: Ley Federal del Trabajo (México), vigente. Cómputo del
// plazo de prescripción según el Título Décimo LFT, en días naturales
// exactos contados a partir del día siguiente al hecho generador (ver
// TIPO_ASUNTO_PLAZOS): despido, Art. 518 LFT, 60 días, conforme a la
// jurisprudencia de la Segunda Sala de la SCJN (tesis 2028593); rescisión
// —el trabajador se separa por causa imputable al patrón—, Art. 517 LFT,
// 30 días; riesgo de trabajo y beneficiarios, Art. 519 LFT, 730 días; el
// resto de las prestaciones, Art. 516 LFT, 365 días. Todos los plazos se
// suspenden durante el procedimiento de conciliación (Art. 684-B / 521
// fracc. III LFT) y se reanudan al día siguiente de la constancia de no
// conciliación.
// =====================================================================

// =====================================================================
// Capa de datos: todo se guarda en MySQL a través de la API en api/*.php.
// La sesión del usuario vive en una cookie de sesión de PHP (httponly, no
// accesible desde JS), y cada petición que modifica datos incluye el token
// CSRF que entrega el servidor al iniciar sesión / al restaurar sesión.
// =====================================================================
const API_BASE = 'api/';
let CSRF_TOKEN = null;

// Letra más grande (15 nov 2026, pedido explícito del usuario -- usa
// lentes y el texto se ve muy chico). La app tiene ~380 tamaños de letra
// fijos en px, repartidos entre style.css y cientos de estilos inline
// dentro de app.js -- reescribirlos uno por uno habría sido enorme y
// arriesgado. En vez de eso, un solo toggle aplica `zoom` (no
// `transform:scale`, que rompe los elementos `position:fixed` como los
// modales) sobre <body>: el navegador re-calcula el layout completo como
// si cambiara la densidad de pixeles, así que agranda TODO por igual
// (inline o de la hoja de estilos) sin tocar ningún tamaño individual.
// Preferencia por dispositivo, no por cuenta -- se guarda en localStorage,
// nunca en el servidor.
let LETRA_GRANDE = (()=>{ try{ return localStorage.getItem('letraGrande') === '1'; }catch(e){ return false; } })();
function aplicarLetraGrande(){
  try{ document.body.classList.toggle('letra-grande', LETRA_GRANDE); }catch(e){}
}
aplicarLetraGrande();

async function api(method, path, body){
  const opts = {method, headers:{}, credentials:'same-origin'};
  if(body !== undefined){
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  if(method !== 'GET' && CSRF_TOKEN){
    opts.headers['X-CSRF-Token'] = CSRF_TOKEN;
  }
  let res, json;
  try{
    res = await fetch(API_BASE + path, opts);
    json = await res.json();
  }catch(e){
    throw new Error('No se pudo conectar con el servidor. Revisa tu conexión e intenta de nuevo.');
  }
  if(!json || json.ok !== true){
    const msg = (json && json.error) ? json.error : ('Error del servidor ('+res.status+').');
    throw new Error(msg);
  }
  return json.data;
}

// Sube y manda una imagen o PDF por WhatsApp (ej. comprobante de una
// devolución, un cálculo) -- aparte de api() porque es un archivo real
// (multipart/form-data), no JSON.
async function apiSubirImagen(telefono, file){
  const form = new FormData();
  form.append('telefono', telefono);
  form.append('archivo', file);
  const headers = {};
  if(CSRF_TOKEN) headers['X-CSRF-Token'] = CSRF_TOKEN;
  let res, json;
  try{
    res = await fetch(API_BASE + 'prospectos_enviar_imagen.php', {method:'POST', credentials:'same-origin', headers, body:form});
    json = await res.json();
  }catch(e){
    throw new Error('No se pudo conectar con el servidor. Revisa tu conexión e intenta de nuevo.');
  }
  if(!json || json.ok !== true){
    const msg = (json && json.error) ? json.error : ('Error del servidor ('+res.status+').');
    throw new Error(msg);
  }
  return json.data;
}

function mapRol(rolDb){ return rolDb === 'administrador' ? 'Administrador' : 'Socio/a'; }

let CURRENT_USER = null;
let VIEW = "tablero";
let FILTER_STATUS = "todos";
let ORDEN_RECIENTES = false; // (6-dic-2026) botón "🆕 Recientes" en Expedientes
let SEARCH_TERM = "";
let CASES_DATA = []; // expedientes que devuelve la API (ya con meta anidada)
let PROSPECTOS = []; // leads de despido CDMX/Edomex captados por el bot de WhatsApp
let PROSPECTO_ABIERTO = null; // id del prospecto cuyo chat está abierto en el modal
let PROSPECTO_MENSAJES = []; // historial de WhatsApp del prospecto abierto
let PROSPECTOS_MOSTRAR_ATENDIDOS = false; // solo se ve lo pendiente por atender por default (ver prospectosHTML)
let PROSPECTOS_TAB = 'asesoria_paga'; // pestaña activa en Prospectos: 'asesoria_paga', 'control_expedientes', 'reclamo' o 'atencion_directa' -- ya no hay contacto gratis, no existe pestaña de despido

// Vista "Jurisprudencia" — buscador sobre la biblioteca de tesis de la SCJN
// (compartida entre todos los despachos, ver jurisprudencia_tesis). Primero
// filtra candidatas con búsqueda de texto normal de MySQL (gratis) y luego
// la IA solo revisa ese puñado — ver api/jurisprudencia_buscar.php.
let JURISPRUDENCIA_PREGUNTA = '';
let JURISPRUDENCIA_CARGANDO = false;
let JURISPRUDENCIA_ERROR = '';
let JURISPRUDENCIA_RESULTADO = null; // {respuesta, tesis:[...]}
let JURISPRUDENCIA_TESIS_ABIERTA = null; // registro_digital mostrado en el modal de texto completo
let JURISPRUDENCIA_MATCHES = []; // tesis nuevas que el cruce automático ya vinculó a expedientes activos

async function loadJurisprudenciaMatches(){
  try{ JURISPRUDENCIA_MATCHES = (await api('GET', 'jurisprudencia_matches_list.php')).matches; }
  catch(e){ JURISPRUDENCIA_MATCHES = []; }
}

// Vista "Conversaciones (WhatsApp)" (solo Administrador) — control de
// calidad del bot: TODAS las conversaciones, hayan calificado como
// prospecto o no, para poder revisar qué está contestando el bot.
let CONVERSACIONES = [];
let CONVERSACIONES_STATS = {};
let RESUMENES_EJECUTIVOS = [];
let RESUMEN_EJECUTIVO_GENERANDO = false;
let RESUMEN_EJECUTIVO_PERIODO = 'semana';
let RESUMEN_EJECUTIVO_DESDE = '';
let RESUMEN_EJECUTIVO_HASTA = '';
let CONVERSACION_ABIERTA = null; // teléfono de la conversación expandida
let CONVERSACION_MENSAJES = [];
let CONVERSACION_RESUMEN = null; // {resumen, mensajes_contados, generado_en} o null

// Actualización automática (como WhatsApp Web): cada POLL_MS se revisa si
// hay mensajes/prospectos nuevos, sin que alguien tenga que recargar la
// página. Solo corre mientras hay sesión y la pestaña está visible (evita
// gastar llamadas de más si la dejan abierta en segundo plano toda la
// noche). Ver iniciarPolling()/pollActualizaciones() más abajo.
const POLL_MS = 8000;
let POLL_TIMER = null;
let REINTENTO_EN_PROGRESO = false; // true mientras corre el reintento en lote de respuestas fallidas
let REINTENTO_PROGRESO_TXT = "";
let ACTIVE_CASE = null;
let MODAL_TAB = "resumen";
let INFORME_EJECUTIVO_STATE = {}; // {[expedienteId]: {cargando, error}} -- estado del informe ejecutivo con IA
let SEGUIMIENTO_IA_BULK = null; // {actual, total} mientras corre "Actualizar todos los informes", null si no está corriendo
let CLIENT_CASE = null; // expediente cargado por el portal de cliente (fuera de CASES_DATA)
let BUSQUEDA_IA_ACTIVA = false; // true cuando se muestra el cuadro de búsqueda con lenguaje natural en Expedientes
let BUSQUEDA_IA_PREGUNTA = '';
let BUSQUEDA_IA_STATE = {cargando:false, resultados:null, error:null, respuesta:'', etiqueta:''}; // resultados: [{id, razon}] en orden de relevancia, o null si no se ha buscado
let BUSQUEDA_IA_INCLUIR_CONCLUIDOS = false; // 29 nov 2026: por defecto la IA solo revisa activos (más barato y rápido)
let RESUMEN_SEMANAL_STATE = {cargando:false, texto:null, error:null, generadoEn:null}; // Resumen semanal del despacho (solo Administrador, ver resumenSemanalHTML())
// Cursos vendidos por mes -- igual que ASESORIAS_POR_MES, se carga solo
// desde la base de datos local (compras_curso, las hechas desde el bot).
// Ya no cubre las ventas de la página vieja de Netlify (esas no dejan
// registro en esta base de datos) -- decisión consciente a cambio de
// tener un panel simple y confiable en vez de depender de consultar
// Mercado Pago en vivo cada vez.
let CURSOS_POR_MES = []; // {mes:'YYYY-MM', vendidos, total, cursos:[{titulo,vendidos,total}]}
let CURSO_MES_ABIERTO = null; // 'YYYY-MM' del mes desplegado en ese panel, o null si ninguno
async function loadCursosPorMes(){
  try{ CURSOS_POR_MES = (await api('GET', 'cursos_ingresos_mensual.php')).meses; }
  catch(e){ CURSOS_POR_MES = []; }
}
// Documentos membretados de cálculo vendidos por mes ($49) -- mismo
// criterio que CURSOS_POR_MES.
let DOCUMENTOS_POR_MES = []; // {mes:'YYYY-MM', vendidos, total}
async function loadDocumentosPorMes(){
  try{ DOCUMENTOS_POR_MES = (await api('GET', 'documentos_calculo_ingresos_mensual.php')).meses; }
  catch(e){ DOCUMENTOS_POR_MES = []; }
}
// Mensajes de WhatsApp enviados por día (últimos 30 días) -- lo que le
// importa a Meta para el cobro por mensaje arriba de 1,000/mes por número.
let MENSAJES_POR_DIA = { dias: [], mes_actual_total: 0, umbral_gratis: 1000 };
async function loadMensajesPorDia(){
  try{ MENSAJES_POR_DIA = await api('GET', 'mensajes_enviados_diarios.php'); }
  catch(e){ MENSAJES_POR_DIA = { dias: [], mes_actual_total: 0, umbral_gratis: 1000 }; }
}
// Los costos mensuales sí siguen consultando algo en vivo (no tienen tabla
// propia), así que se piden a mano con un botón.
let COSTOS_MENSUALES_STATE = {cargando:false, meses:null, error:null, guardando:false};

// Campos que puede llenar/editar el abogado asignado. Cubre lo necesario
// para el seguimiento del asunto y para generar la demanda por combinación
// de correspondencia.
// Lista cerrada de estatus del expediente — reemplaza el campo de texto libre
// para que no queden variantes distintas del mismo estatus (errores de dedo,
// mayúsculas/minúsculas, etc.). Orden alfabético.
const STATUS_OPCIONES = [
  'Conciliación CDMX',
  'Conciliación Edomex',
  'Conciliación Federal CDMX',
  'Conciliación Federal Edomex',
  'Confirmar Federal',
  'Confirmar solicitud CDMX',
  'Constancia presentar demanda',
  'Convenio',
  'El cliente ya no quiso continuar',
  'En espera de fecha',
  'Pagado',
  'Presentar nuevamente la solicitud',
  'Tribunal CDMX',
  'Tribunal Edomex',
  'Tribunal Federal CDMX',
  'Tribunal Federal Edomex',
];

// Catálogo fijo de tipos de asunto y sus plazos de prescripción, en días
// naturales exactos: Art. 518 LFT (despido, 60 días), Art. 517 LFT
// (rescisión — el trabajador se separa por causa imputable al patrón, 30
// días), Art. 519 LFT (riesgo de trabajo y beneficiarios, 730 días) y
// Art. 516 LFT (regla general para el resto de las prestaciones, 365
// días) — ver computePrescripcion().
const TIPO_ASUNTO_DESPIDO = 'Despido';
const TIPO_ASUNTO_PRESTACIONES = 'Prestaciones';
const TIPO_ASUNTO_OTRO = 'Otro';
const TIPO_ASUNTO_OPCIONES = [
  TIPO_ASUNTO_DESPIDO,
  'Rescisión (Art. 51 LFT)',
  'Riesgo de trabajo',
  'Designación de beneficiarios',
  'Prima de antigüedad',
  TIPO_ASUNTO_PRESTACIONES,
];
const TIPO_ASUNTO_PLAZOS = {
  'Despido': {dias: 60, articulo: 'Art. 518 LFT'},
  'Rescisión (Art. 51 LFT)': {dias: 30, articulo: 'Art. 517 LFT'},
  'Riesgo de trabajo': {dias: 730, articulo: 'Art. 519 LFT'},
  'Designación de beneficiarios': {dias: 730, articulo: 'Art. 519 LFT'},
  'Prima de antigüedad': {dias: 365, articulo: 'Art. 516 LFT'},
  'Prestaciones': {dias: 365, articulo: 'Art. 516 LFT'},
};
// Los expedientes ya existentes, capturados antes de que se agregara este
// campo, no tienen tipo_asunto — como el sistema solo manejaba despido
// hasta ahora, se asume ese tipo por defecto para no alterar el plazo que
// ya se les venía calculando. Un tipo escrito a mano (opción "Otro") que
// no está en el catálogo usa la regla general de un año (Art. 516 LFT),
// por ser el plazo por default de cualquier acción de trabajo sin un
// artículo especial que le aplique.
function tipoAsuntoPlazo(kase){
  if(!kase.tipo_asunto) return TIPO_ASUNTO_PLAZOS[TIPO_ASUNTO_DESPIDO];
  return TIPO_ASUNTO_PLAZOS[kase.tipo_asunto] || TIPO_ASUNTO_PLAZOS[TIPO_ASUNTO_PRESTACIONES];
}

// Select del catálogo fijo + "Otro" con texto libre. El <select> y el
// <input> de texto NO llevan la clase edit-field (para que saveCamposBtn
// no los lea directo) — el que de verdad se guarda es el <input type=
// hidden> que ambos actualizan vía bindTipoAsuntoField().
function tipoAsuntoFieldHTML(actual){
  const esCatalogo = actual !== '' && TIPO_ASUNTO_OPCIONES.includes(actual);
  const esOtro = actual !== '' && !esCatalogo;
  return `
    <input type="hidden" class="edit-field" data-field="tipo_asunto" id="tipoAsuntoHidden" value="${escapeHTML(actual)}">
    <select id="tipoAsuntoSelect" style="width:100%; padding:9px 11px; border:1px solid var(--border); border-radius:8px; background:var(--parchment); font-size:13px;">
      <option value="">— Sin definir —</option>
      ${TIPO_ASUNTO_OPCIONES.map(o=>`<option value="${escapeHTML(o)}" ${actual===o?'selected':''}>${escapeHTML(o)}</option>`).join("")}
      <option value="${TIPO_ASUNTO_OTRO}" ${esOtro?'selected':''}>Otro (especifica)</option>
    </select>
    <input type="text" id="tipoAsuntoOtroInput" placeholder="Especifica el tipo de asunto" value="${esOtro?escapeHTML(actual):''}" style="width:100%; margin-top:8px; ${esOtro?'':'display:none;'}">
  `;
}
function bindTipoAsuntoField(){
  const sel = document.getElementById('tipoAsuntoSelect');
  const otro = document.getElementById('tipoAsuntoOtroInput');
  const hidden = document.getElementById('tipoAsuntoHidden');
  if(!sel || !otro || !hidden) return;
  sel.addEventListener('change', ()=>{
    if(sel.value === TIPO_ASUNTO_OTRO){
      otro.style.display = '';
      otro.focus();
      hidden.value = otro.value;
    } else {
      otro.style.display = 'none';
      hidden.value = sel.value;
    }
  });
  otro.addEventListener('input', ()=>{ hidden.value = otro.value; });
}

// Las 9 fracciones del artículo 51 LFT (causas de rescisión imputables al
// patrón). Elegir una arma sola el hecho 4 de la demanda de Rescisión Art.
// 51 (ver construirHechoCausaAuto más abajo) y el "motivo breve" de la
// prestación A) -- así el abogado no redacta ningún párrafo en blanco, solo
// elige la causa y captura la fecha desde la que ocurre (y, si aplica, el
// nombre de quien incurrió en ella).
const FRACCION_51 = {
  I: {
    label: 'I — Engaño sobre las condiciones de trabajo ofrecidas al contratar',
    textoBreve: 'proporcionar a la trabajadora las condiciones de trabajo que le ofreció al contratarla',
    inicio: (tags,k)=> `Es el caso que, desde el inicio de la relación laboral, la demandada me engañó respecto de las condiciones de trabajo que me ofreció al momento de la contratación, hecho del cual tuve conocimiento el ${tags.fecha_desde_incumplimiento_letra}`,
  },
  II: {
    label: 'II — Violencia, injurias o malos tratos (dentro del servicio)',
    textoBreve: 'abstenerse de incurrir, por sí o por conducto de su personal, en actos de violencia, injurias o malos tratamientos en contra de la suscrita',
    inicio: (tags,k)=> `Es el caso que, a partir del ${tags.fecha_desde_incumplimiento_letra}, ${tags.persona_responsable_incumplimiento} incurrió, dentro del servicio, en actos de violencia, injurias y malos tratamientos en contra de la suscrita, siendo de tal manera graves que hicieron imposible la continuación de la relación de trabajo`,
  },
  III: {
    label: 'III — Violencia, injurias o malos tratos (fuera del servicio)',
    textoBreve: 'abstenerse de incurrir, por sí o por conducto de su personal, en actos de violencia, injurias o malos tratamientos en contra de la suscrita',
    inicio: (tags,k)=> `Es el caso que, a partir del ${tags.fecha_desde_incumplimiento_letra}, ${tags.persona_responsable_incumplimiento} incurrió, fuera del servicio, en actos de violencia, injurias y malos tratamientos en contra de la suscrita, siendo de tal manera graves que hicieron imposible la continuación de la relación de trabajo`,
  },
  IV: {
    label: 'IV — Reducción del salario',
    textoBreve: 'no reducir el salario que le correspondía a la trabajadora',
    inicio: (tags,k)=> `Es el caso que, a partir del ${tags.fecha_desde_incumplimiento_letra}, la demandada redujo unilateralmente el salario que venía percibiendo la suscrita, sin mi consentimiento y sin causa legal que lo justificara`,
  },
  V: {
    label: 'V — Falta de pago del salario en la fecha o lugar convenidos',
    textoBreve: 'pagar el salario correspondiente en la fecha o lugar convenidos',
    inicio: (tags,k)=> `Es el caso que, a partir del ${tags.fecha_desde_incumplimiento_letra}, la demandada dejó de cubrirme el pago del salario correspondiente en la fecha y lugar convenidos y acostumbrados, pese a los requerimientos que realicé para su pago`,
  },
  VI: {
    label: 'VI — Perjuicios maliciosos en herramientas o útiles de trabajo',
    textoBreve: 'evitar que se causaran perjuicios maliciosos en las herramientas o útiles de trabajo de la suscrita',
    inicio: (tags,k)=> `Es el caso que, a partir del ${tags.fecha_desde_incumplimiento_letra}, ${tags.persona_responsable_incumplimiento} causó maliciosamente perjuicios en las herramientas y útiles de trabajo de la suscrita`,
  },
  VII: {
    label: 'VII — Falta de condiciones higiénicas o de seguridad',
    textoBreve: 'proporcionar condiciones higiénicas y de seguridad en el centro de trabajo',
    inicio: (tags,k)=> `Es el caso que, a partir del ${tags.fecha_desde_incumplimiento_letra}, la demandada puso en peligro mi seguridad al carecer el establecimiento de condiciones higiénicas y de seguridad, y al no cumplir con las medidas preventivas que las leyes establecen`,
  },
  VIII: {
    label: 'VIII — Imprudencia o descuido inexcusable que compromete la seguridad',
    textoBreve: 'evitar poner en riesgo, por imprudencia o descuido inexcusable, la seguridad del establecimiento o de las personas que ahí se encuentran',
    inicio: (tags,k)=> `Es el caso que, a partir del ${tags.fecha_desde_incumplimiento_letra}, ${tags.persona_responsable_incumplimiento} comprometió, con su imprudencia o descuido inexcusable, la seguridad del establecimiento y de las personas que ahí se encontraban, incluida la suscrita`,
  },
  IX: {
    label: 'IX — Causas análogas, igualmente graves',
    textoBreve: 'cumplir con sus obligaciones laborales',
    inicio: (tags,k)=> `Es el caso que, a partir del ${tags.fecha_desde_incumplimiento_letra}, la demandada incurrió en conductas análogas a las demás causales de rescisión previstas en el artículo 51 de la Ley Federal del Trabajo, igualmente graves y de consecuencias semejantes`,
  },
};
const FRACCION_51_SELECT_OPTIONS = Object.keys(FRACCION_51).map(code => ({value: code, label: FRACCION_51[code].label}));

// Valores exactos que guarda `tipo_demanda` -- un campo nuevo (11 nov
// 2026, pedido explícito del usuario), SEPARADO de `tipo_asunto` (ese
// solo calcula el plazo de prescripción, Despido/Prestaciones/Otro -- no
// debía reutilizarse para esto, son conceptos legales distintos). Define
// qué formato de demanda se va a presentar y, con eso, "Editar datos"
// muestra solo los campos que ese formato necesita (ver el filtro de
// EDITABLE_FIELDS por f.scope más abajo en MODAL_TAB==='editar').
const TIPO_DEMANDA_OPCIONES = ['Demanda (despido / prestaciones)', 'Rescisión Art. 51', 'Prima de antigüedad'];
const EDITABLE_FIELDS = [
  {key:'tipo_asunto', label:'Tipo de asunto', type:'tipo_asunto'},
  {key:'tipo_demanda', label:'Tipo de demanda a presentar', type:'select', options:TIPO_DEMANDA_OPCIONES},
  // (28 nov 2026, decisión del Lic.) Qué parte representa el despacho -- la IA lo usa para saber qué
  // términos de un acuerdo son "nuestros" (pendiente automático + aviso al celular). Vacío = actora.
  {key:'representamos', label:'Representamos a', type:'select', options:[{value:'actora', label:'Parte actora (trabajador)'}, {value:'demandada', label:'Parte demandada (empresa)'}]},
  {key:'actor', label:'Nombre del actor (trabajador)'},
  {key:'curp', label:'CURP del actor'},
  {key:'telefono', label:'Teléfono'},
  {key:'correo', label:'Correo electrónico'},
  // (6-dic-2026, decisión del Lic.) Datos iniciales que se le piden al cliente (migración 085).
  // La IA los llena sola desde la demanda, el texto del cliente, INE, CURP e IMSS.
  {key:'domicilio_actor', label:'Domicilio particular del trabajador', type:'textarea'},
  {key:'numero_ine', label:'Clave de elector (INE)'},
  {key:'estado_civil', label:'Estado civil'},
  {key:'firmo_renuncia', label:'¿Firmó renuncia?', type:'select', options:['Sí','No']},
  {key:'relato_hechos', label:'Relatoría de los hechos del despido (lo que contó el cliente)', type:'textarea'},
  {key:'demandado', label:'Nombre del demandado (razón social)'},
  {key:'giro_empresa', label:'Giro de la empresa'},
  {key:'dom_demandado', label:'Domicilio del demandado (para emplazamiento)'},
  {key:'puesto', label:'Puesto que desempeñaba'},
  {key:'fecha_ingreso', label:'Fecha de ingreso', type:'date'},
  {key:'fecha_baja', label:'Fecha de baja / despido', type:'date'},
  {key:'salario_mensual', label:'Salario mensual', type:'number'},
  {key:'salario_diario', label:'Salario diario', type:'number'},
  {key:'sdi', label:'Salario diario integrado', type:'number'},
  // Constancia de semanas cotizadas del IMSS (6-dic-2026). La fecha de alta del IMSS NO es
  // la fecha de ingreso: va aparte.
  {key:'nss', label:'IMSS — Número de Seguridad Social (NSS)'},
  {key:'semanas_cotizadas', label:'IMSS — semanas cotizadas', type:'number'},
  {key:'salario_imss', label:'IMSS — salario registrado (SBC)', type:'number'},
  {key:'fecha_alta_imss', label:'IMSS — fecha de alta con este patrón', type:'date'},
  {key:'patron_imss', label:'IMSS — patrón registrado (razón social)'},
  {key:'instancia', label:'Centro de Conciliación (mientras el asunto no pase a Tribunal)'},
  {key:'tribunal', label:'Tribunal', type:'tribunal'},
  {key:'exp', label:'Número de expediente'},
  {key:'status', label:'Estatus', type:'select', options:STATUS_OPCIONES},
  // Solo aplican a una demanda por despido clásico -- no a Rescisión
  // Art. 51 (ahí es el trabajador quien decide irse, no hay "quien
  // despidió") ni a Prima de antigüedad (reclamo puntual de jubilación,
  // sin despido de por medio). Confirmado en vivo por el usuario (11 nov
  // 2026): se veían sin querer al elegir Prima de antigüedad.
  {key:'quien_despidio', label:'Nombre de quien despidió', scope:'Demanda (despido / prestaciones)'},
  {key:'puesto_despidio', label:'Puesto de quien despidió', scope:'Demanda (despido / prestaciones)'},
  {key:'hora_despido', label:'Hora del despido', scope:'Demanda (despido / prestaciones)'},
  // Horario/jornada: lo reutiliza Rescisión Art. 51 para su checkbox de
  // "Horas extras" (ver PRESTACIONES_RESCISION_OPCIONES, horas_entrada/
  // salida/comida/dias_laborados) -- confirmado por código. Prima de
  // antigüedad es un trámite administrativo puntual (RH/CFDI/pericial
  // caligráfica) sin ninguna referencia a jornada ni horas extra, así que
  // se oculta ahí.
  {key:'hora_entrada', label:'Horario — hora de entrada', type:'time', scope:['Demanda (despido / prestaciones)','Rescisión Art. 51']},
  {key:'hora_salida', label:'Horario — hora de salida real (incluyendo tiempo extra)', type:'time', scope:['Demanda (despido / prestaciones)','Rescisión Art. 51']},
  {key:'comida_inicio', label:'Horario — comida, hora de inicio (opcional, déjalo vacío para no especificar)', type:'time', scope:['Demanda (despido / prestaciones)','Rescisión Art. 51']},
  {key:'comida_fin', label:'Horario — comida, hora de fin (opcional, déjalo vacío para no especificar)', type:'time', scope:['Demanda (despido / prestaciones)','Rescisión Art. 51']},
  {key:'dias_laborados', label:'Horario — días que laboraba, en texto (ej. "lunes a sábado")', scope:['Demanda (despido / prestaciones)','Rescisión Art. 51']},
  {key:'dias_laborados_num', label:'Horario — cuántos días laboraba por semana (para calcular las horas extra semanales)', type:'number', scope:['Demanda (despido / prestaciones)','Rescisión Art. 51']},
  {key:'tipo_jornada', label:'Horario — tipo de jornada', type:'select', options:['Diurna','Nocturna','Mixta'], scope:['Demanda (despido / prestaciones)','Rescisión Art. 51']},
  // Rescisión Art. 51 (ver "Otras plantillas de escritos" → Rescisión Art. 51).
  // El "motivo breve" de la prestación A) se arma solo a partir de la
  // fracción elegida -- ver FRACCION_51 más abajo. Solo se muestran en
  // "Editar datos" cuando tipo_demanda = 'Rescisión Art. 51' (scope).
  {key:'rescision_fraccion', label:'Rescisión — causa (fracción del art. 51 LFT)', type:'select', options:FRACCION_51_SELECT_OPTIONS, scope:'Rescisión Art. 51'},
  {key:'fecha_rescision', label:'Rescisión — fecha en que el actor decidió rescindir', type:'date', scope:'Rescisión Art. 51'},
  {key:'fecha_desde_incumplimiento', label:'Rescisión — fecha desde la que ocurre el incumplimiento/causa', type:'date', scope:'Rescisión Art. 51'},
  {key:'persona_responsable_incumplimiento', label:'Rescisión — nombre de quien incurrió en la causa (si no es la empresa en general)', scope:'Rescisión Art. 51'},
  {key:'hecho_causa_narrativa', label:'Rescisión — hecho de la causal (redáctalo completo, el sistema ya no arma ningún párrafo automático)', type:'textarea', scope:'Rescisión Art. 51'},
  // Prima de antigüedad (estilo jubilación / apartado B) -- ver "Otras
  // plantillas de escritos". Solo se muestran cuando tipo_demanda =
  // 'Prima de antigüedad' (scope).
  {key:'monto_prima_antiguedad', label:'Prima antigüedad — monto reclamado', type:'number', scope:'Prima de antigüedad'},
  {key:'fecha_solicitud_interna', label:'Prima antigüedad — fecha de la solicitud interna de pago', type:'date', scope:'Prima de antigüedad'},
  {key:'hora_solicitud_interna', label:'Prima antigüedad — hora de la solicitud interna', type:'time', scope:'Prima de antigüedad'},
  {key:'folio_solicitud_interna', label:'Prima antigüedad — folio asignado a la solicitud', scope:'Prima de antigüedad'},
  {key:'funcionario_rh_nombre', label:'Prima antigüedad — nombre del funcionario de RH que recibió la solicitud', scope:'Prima de antigüedad'},
  {key:'funcionario_rh_puesto', label:'Prima antigüedad — puesto de ese funcionario', scope:'Prima de antigüedad'},
  {key:'numero_oficio_respuesta', label:'Prima antigüedad — número de oficio de respuesta (negativa)', scope:'Prima de antigüedad'},
  {key:'fecha_oficio_respuesta', label:'Prima antigüedad — fecha del oficio de respuesta', type:'date', scope:'Prima de antigüedad'},
  {key:'director_firma_nombre', label:'Prima antigüedad — nombre de quien firma el oficio de negativa', scope:'Prima de antigüedad'},
  {key:'coordinador_archivo_nombre', label:'Prima antigüedad — nombre del Coordinador de Archivo (verificó)', scope:'Prima de antigüedad'},
  {key:'gerente_gestion_nombre', label:'Prima antigüedad — nombre del Gerente de Gestión y Servicios al Personal (autorizó)', scope:'Prima de antigüedad'},
  {key:'folio_fiscal_cfdi', label:'Prima antigüedad — folio fiscal del CFDI/recibo de nómina ofrecido', scope:'Prima de antigüedad'},
  {key:'periodo_recibo_desde', label:'Prima antigüedad — periodo del recibo CFDI, desde', type:'date', scope:'Prima de antigüedad'},
  {key:'periodo_recibo_hasta', label:'Prima antigüedad — periodo del recibo CFDI, hasta', type:'date', scope:'Prima de antigüedad'},
  {key:'salario_quincenal_num', label:'Prima antigüedad — salario quincenal', type:'number', scope:'Prima de antigüedad'},
  {key:'rfc_emisor_demandado', label:'Prima antigüedad — RFC de la demandada (emisor del CFDI)', scope:'Prima de antigüedad'},
  {key:'fecha_hoja_servicios', label:'Prima antigüedad — fecha de la Hoja Única de Servicios', type:'date', scope:'Prima de antigüedad'},
  {key:'numero_documento_fump', label:'Prima antigüedad — número de documento del Formato Único de Movimientos de Personal', scope:'Prima de antigüedad'},
  {key:'fecha_documento_fump', label:'Prima antigüedad — fecha de elaboración de ese documento', type:'date', scope:'Prima de antigüedad'},
  // Prima de antigüedad usa pericial caligráfica y verificación de CFDI
  // como pruebas (sin testigos) -- confirmado con el usuario (11 nov 2026).
  {key:'testigos', label:'Nombre de los testigos', scope:['Demanda (despido / prestaciones)','Rescisión Art. 51']},
  {key:'dom_testigos', label:'Domicilios de los testigos', scope:['Demanda (despido / prestaciones)','Rescisión Art. 51']},
  {key:'ultima_nota', label:'Última actuación / nota'},
  {key:'aguinaldo_dias_pactados', label:'Aguinaldo — días pactados (solo si es mayor al mínimo de 15)', type:'number'},
  {key:'dias_salarios_devengados', label:'Salarios devengados pendientes — días sin pagar', type:'number'},
  {key:'fecha_desde_salarios_devengados', label:'Salarios devengados — desde qué fecha', type:'date'},
  {key:'dias_vacaciones_anteriores_reclamados', label:'Vacaciones de periodos anteriores — días que reclama (ver el máximo no prescrito en "Cálculo de liquidación")', type:'number'},
  {key:'prima_vacacional_pct_pactada', label:'Prima vacacional pactada (%) — solo si es mayor al mínimo de 25% (deja vacío si es el mínimo)', type:'number'},
];
// La indemnización constitucional, la prima de antigüedad, las vacaciones
// proporcionales, la prima vacacional y el aguinaldo proporcional YA NO se
// capturan a mano aquí: el sistema los calcula solos a partir de fecha de
// ingreso, fecha de baja, salario y el salario mínimo vigente — ver
// computeLiquidacion() y la pestaña "Cálculo de liquidación".

// ---------------------------------------------------------------
// Catálogo nacional de tribunales laborales (locales + federales),
// construido a partir de investigación en fuentes oficiales de cada
// Poder Judicial estatal y del directorio OAJ/CJF (julio 2026). Los
// 13 estados con lista cerrada están verificados contra fuente oficial
// primaria; el resto usa 'Otro (especificar)' hasta verificarse. Lo
// que se escribe en 'Otro' se guarda vía tribunales_custom_add.php y
// se suma al catálogo compartido para todos — ver tribunalFieldHTML()
// y bindTribunalFieldEvents().
// ---------------------------------------------------------------
const ESTADOS_MX = [
  "Aguascalientes",
  "Baja California",
  "Baja California Sur",
  "Campeche",
  "Chiapas",
  "Chihuahua",
  "Ciudad de México",
  "Coahuila de Zaragoza",
  "Colima",
  "Durango",
  "Estado de México",
  "Guanajuato",
  "Guerrero",
  "Hidalgo",
  "Jalisco",
  "Michoacán",
  "Morelos",
  "Nayarit",
  "Nuevo León",
  "Oaxaca",
  "Puebla",
  "Querétaro",
  "Quintana Roo",
  "San Luis Potosí",
  "Sinaloa",
  "Sonora",
  "Tabasco",
  "Tamaulipas",
  "Tlaxcala",
  "Veracruz",
  "Yucatán",
  "Zacatecas",
];

// Estados con catálogo LOCAL cerrado y verificado al 100% contra fuente
// oficial primaria (julio 2026). Los demás estados no aparecen aquí: para
// ellos el selector solo ofrece 'Otro (especificar)' + lo ya agregado a
// tribunales_custom.
const TRIBUNALES_LOCALES_MX = {
  "Baja California": [
    "Tribunal Laboral Ensenada",
    "Tribunal Laboral Mexicali",
    "Tribunal Laboral San Quintín",
    "Tribunal Laboral Tecate",
    "Tribunal Laboral Tijuana",
  ],
  "Baja California Sur": [
    "Tribunal Laboral del Partido Judicial de La Paz",
    "Tribunal Laboral del Partido Judicial de Los Cabos, residencia San José del Cabo",
    "Tribunal Laboral del Partido Judicial de Los Cabos, residencia Cabo San Lucas",
    "Tribunal Laboral del Partido Judicial de Comondú, sede Ciudad Constitución",
    "Tribunal Laboral del Partido Judicial de Loreto",
    "Tribunal Laboral del Partido Judicial de Mulegé, residencia Santa Rosalía",
  ],
  "Chiapas": [
    "Juzgado Primero Especializado en Materia Laboral, Región Uno (Tuxtla Gutiérrez)",
    "Juzgado Segundo Especializado en Materia Laboral, Región Uno (Tuxtla Gutiérrez)",
    "Juzgado Especializado en Materia Laboral, Región Dos (Tapachula)",
  ],
  "Chihuahua": [
    "Tribunal Laboral — Chihuahua (capital)",
    "Tribunal Laboral — Delicias",
    "Tribunal Laboral — Ciudad Juárez",
  ],
  // Tribunales Laborales LOCALES de la Ciudad de México (Poder Judicial de
  // la CDMX, post-reforma laboral 2022) -- NO confundir con los
  // "...FEDERAL..." de TRIBUNALES_FEDERALES_MX, que son un sistema
  // completamente distinto (Poder Judicial de la Federación) aunque
  // también tengan sede física en la CDMX. Formato confirmado real
  // (capturas de pantalla del Buzón Electrónico Laboral del PJCDMX, 10 nov
  // 2026: "4 LABORAL DE ASUNTOS INDIVIDUALES DE LA CDMX", "6 LABORAL...",
  // "7 LABORAL...", "8 LABORAL..." -- el 1/2/3/5/9 se completaron por ser
  // la misma numeración secuencial, confirmada por fuente oficial (9
  // Tribunales Laborales de Asuntos Individuales según el organigrama
  // 2024 del TSJCDMX) pero SIN captura real de esos 5 -- si alguno no
  // coincide exacto con lo que se ve en el Buzón, avisar para corregirlo.
  "Ciudad de México": [
    "1 LABORAL DE ASUNTOS INDIVIDUALES DE LA CDMX",
    "2 LABORAL DE ASUNTOS INDIVIDUALES DE LA CDMX",
    "3 LABORAL DE ASUNTOS INDIVIDUALES DE LA CDMX",
    "4 LABORAL DE ASUNTOS INDIVIDUALES DE LA CDMX",
    "5 LABORAL DE ASUNTOS INDIVIDUALES DE LA CDMX",
    "6 LABORAL DE ASUNTOS INDIVIDUALES DE LA CDMX",
    "7 LABORAL DE ASUNTOS INDIVIDUALES DE LA CDMX",
    "8 LABORAL DE ASUNTOS INDIVIDUALES DE LA CDMX",
    "9 LABORAL DE ASUNTOS INDIVIDUALES DE LA CDMX",
  ],
  "Coahuila de Zaragoza": [
    "Tribunal Laboral del Distrito Judicial de Saltillo",
    "Tribunal Laboral del Distrito Judicial de Torreón",
    "Tribunal Laboral del Distrito Judicial de Monclova",
    "Tribunal Laboral del Distrito Judicial de la Región Carbonífera (San Juan de Sabinas)",
    "Tribunal Laboral del Distrito Judicial de Río Grande (Piedras Negras)",
    "Tribunal Laboral del Distrito Judicial de Acuña",
  ],
  "Estado de México": [
    "PRIMER TRIBUNAL LABORAL DE LA REGIÓN JUDICIAL DE ECATEPEC",
    "PRIMER TRIBUNAL LABORAL DE LA REGIÓN JUDICIAL DE TEXCOCO",
    "SEGUNDO TRIBUNAL LABORAL DE LA REGIÓN JUDICIAL DE TEXCOCO, CON RESIDENCIA EN NEZAHUALCÓYOTL",
    "TERCER TRIBUNAL LABORAL DE LA REGIÓN JUDICIAL DE TEXCOCO, CON RESIDENCIA EN TEOTIHUACÁN",
    "PRIMER TRIBUNAL LABORAL DE LA REGIÓN JUDICIAL DE TLALNEPANTLA",
    "SEGUNDO TRIBUNAL LABORAL DE LA REGIÓN JUDICIAL DE TLALNEPANTLA, CON RESIDENCIA EN NAUCALPAN",
    "TERCER TRIBUNAL LABORAL DE LA REGIÓN JUDICIAL DE TLALNEPANTLA, CON RESIDENCIA EN CUAUTITLÁN IZCALLI",
    "PRIMER TRIBUNAL LABORAL DE LA REGIÓN JUDICIAL DE TOLUCA, CON RESIDENCIA EN XONACATLÁN",
    "SEGUNDO TRIBUNAL LABORAL DE LA REGIÓN JUDICIAL DE TOLUCA, CON RESIDENCIA EN XONACATLÁN",
    "TERCER TRIBUNAL LABORAL DE LA REGIÓN JUDICIAL DE TOLUCA",
    "TRIBUNAL LABORAL ITINERANTE DEL ESTADO DE MÉXICO",
  ],
  "Hidalgo": [
    "Tribunal Laboral del Poder Judicial del Estado de Hidalgo (Pachuca)",
  ],
  "Jalisco": [
    "Primer Tribunal Laboral (Región I — Zapopan)",
    "Segundo Tribunal Laboral (Región I — Zapopan)",
    "Tercer Tribunal Laboral (Región I — Zapopan)",
    "Cuarto Tribunal Laboral (Región I — Zapopan)",
    "Quinto Tribunal Laboral (Región I — Zapopan)",
    "Sexto Tribunal Laboral (Región I — Zapopan)",
    "Séptimo Tribunal Laboral (Región I — Zapopan)",
    "Octavo Tribunal Laboral (Región I — Zapopan)",
    "Noveno Tribunal Laboral (Región I — Zapopan)",
    "Décimo Tribunal Laboral (Región I — Zapopan)",
    "Décimo Primer Tribunal Laboral (Región I — Zapopan)",
    "Décimo Segundo Tribunal Laboral (Región I — Zapopan)",
    "Décimo Tercer Tribunal Laboral (Región I — Zapopan)",
    "Décimo Cuarto Tribunal Laboral (Región I — Zapopan)",
    "Décimo Quinto Tribunal Laboral (Región I — Zapopan)",
    "Décimo Sexto Tribunal Laboral (Región I — Zapopan)",
    "Décimo Séptimo Tribunal Laboral (Región I — Zapopan)",
    "Décimo Octavo Tribunal Laboral (Región I — Zapopan)",
    "Décimo Noveno Tribunal Laboral (Región I — Zapopan)",
    "Vigésimo Tribunal Laboral (Región I — Zapopan)",
    "Vigésimo Primer Tribunal Laboral (Región I — Zapopan)",
    "Vigésimo Segundo Tribunal Laboral (Región I — Zapopan)",
    "Vigésimo Tercer Tribunal Laboral (Región I — Zapopan)",
    "Vigésimo Cuarto Tribunal Laboral (Región I — Zapopan)",
    "Primer Tribunal Laboral (Región 2 — Puerto Vallarta)",
    "Segundo Tribunal Laboral (Región 2 — Puerto Vallarta)",
    "Tribunal Laboral (Región 3 — Zapotlán El Grande / Ciudad Guzmán)",
    "Tribunal Laboral (Región 4 — Lagos de Moreno)",
    "Tribunal Laboral (Región 5 — Ocotlán)",
    "Tribunal Laboral (Región 6 — Autlán de Navarro)",
  ],
  "Oaxaca": [
    "Juzgado Primero Laboral del Circuito Judicial del Centro (Santa Lucía del Camino)",
    "Juzgado Segundo Laboral del Circuito Judicial del Centro (Santa Lucía del Camino)",
  ],
  "Quintana Roo": [
    "Tribunal Laboral de Chetumal",
    "Tribunal Primero Laboral de Cancún",
    "Tribunal Segundo Laboral de Cancún",
    "Tribunal Laboral de Playa del Carmen",
  ],
  "Sonora": [
    "Primer Tribunal Laboral del Distrito Judicial 1 (Hermosillo)",
    "Segundo Tribunal Laboral del Distrito Judicial 1 (Hermosillo)",
    "Tercer Tribunal Laboral del Distrito Judicial 1 (Hermosillo)",
    "Primer Tribunal Laboral del Distrito Judicial 2 (Ciudad Obregón)",
    "Primer Tribunal Laboral del Distrito Judicial 3 (Nogales)",
    "Primer Tribunal Laboral del Distrito Judicial 4 (San Luis Río Colorado)",
    "Primer Tribunal Laboral del Distrito Judicial 5 (Puerto Peñasco)",
    "Primer Tribunal Laboral del Distrito Judicial 6 (Navojoa)",
    "Primer Tribunal Laboral del Distrito Judicial 7 (Guaymas)",
  ],
  "Tabasco": [
    "Primer Tribunal Laboral Región 01, Centro (Villahermosa)",
    "Segundo Tribunal Laboral Región 01, Centro (Villahermosa)",
    "Tercer Tribunal Laboral Región 01, Centro (Villahermosa)",
    "Cuarto Tribunal Laboral Región 01, Centro (Villahermosa)",
    "Tribunal Laboral Región 02 (Cunduacán)",
    "Tribunal Laboral Región 03 (Macuspana)",
  ],
  "Tamaulipas": [
    "Región I — Ciudad Victoria: Juzgado de Justicia Laboral",
    "Región II — El Mante: Juzgado de Justicia Laboral",
    "Región III — Matamoros: Juzgado de Justicia Laboral",
    "Región IV — Nuevo Laredo: Juzgado de Justicia Laboral",
    "Región V — Reynosa: Primer Tribunal Laboral",
    "Región V — Reynosa: Segundo Tribunal Laboral",
    "Región VI — Altamira: Primer Tribunal Laboral",
    "Región VI — Altamira: Segundo Tribunal Laboral",
  ],
  "Zacatecas": [
    "Tribunal Laboral de Zacatecas",
    "Tribunal Laboral de Fresnillo",
  ],
};

// Tribunales Laborales Federales de primera instancia (Asuntos
// Individuales + Asuntos Colectivos) por estado — directorio oficial OAJ
// (oaj.gob.mx/Directorios), 254 órganos federales de materia de trabajo
// revisados, de los cuales estos 133 son de primera instancia (los que
// aplican para radicar una demanda; se excluyen a propósito Juzgados de
// Distrito y Tribunales Colegiados, que son de amparo, no de radicación).
const TRIBUNALES_FEDERALES_MX = {
  "Aguascalientes": [
    "PRIMER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES EN EL ESTADO DE AGUASCALIENTES, CON SEDE EN AGUASCALIENTES",
    "SEGUNDO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES EN EL ESTADO DE AGUASCALIENTES, CON SEDE EN AGUASCALIENTES",
  ],
  "Baja California": [
    "SEGUNDO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES EN EL ESTADO DE BAJA CALIFORNIA, CON SEDE EN TIJUANA",
    "TERCER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE BAJA CALIFORNIA, CON SEDE EN TIJUANA",
    "PRIMER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES EN EL ESTADO DE BAJA CALIFORNIA, CON SEDE EN ENSENADA",
  ],
  "Baja California Sur": [
    "TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES EN EL ESTADO DE BAJA CALIFORNIA SUR, CON SEDE EN LA PAZ",
  ],
  "Campeche": [
    "PRIMER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL DE ESTADO DE CAMPECHE, CON SEDE EN CAMPECHE.",
    "SEGUNDO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL DE ESTADO DE CAMPECHE, CON SEDE EN CAMPECHE.",
    "TERCER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL DE ESTADO DE CAMPECHE, CON SEDE EN CD. DEL CARMEN.",
    "CUARTO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL DE ESTADO DE CAMPECHE, CON SEDE EN CD. DEL CARMEN.",
    "QUINTO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL DE ESTADO DE CAMPECHE, CON SEDE EN CD. DEL CARMEN.",
  ],
  "Chiapas": [
    "PRIMER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL DE ESTADO DE CHIAPAS, CON SEDE EN TUXTLA.",
    "SEGUNDO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL DE ESTADO DE CHIAPAS, CON SEDE EN TUXTLA.",
    "TERCER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL DE ESTADO DE CHIAPAS, CON SEDE EN TUXTLA.",
  ],
  "Chihuahua": [
    "PRIMER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE CHIHUAHUA, CON SEDE EN CHIHUAHUA",
    "SEGUNDO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE CHIHUAHUA, CON SEDE EN CHIHUAHUA",
    "TERCER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE CHIHUAHUA, CON SEDE EN CIUDAD JUÁREZ",
  ],
  "Ciudad de México": [
    "TRIBUNAL LABORAL FEDERAL DE ASUNTOS COLECTIVOS, CON SEDE EN LA CIUDAD DE MÉXICO.",
    "PRIMER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, CON SEDE EN LA CIUDAD DE MÉXICO",
    "SEGUNDO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, CON SEDE EN LA CIUDAD DE MÉXICO",
    "TERCER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, CON SEDE EN LA CIUDAD DE MÉXICO",
    "CUARTO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, CON SEDE EN LA CIUDAD DE MÉXICO",
    "QUINTO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, CON SEDE EN LA CIUDAD DE MÉXICO",
    "SEXTO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, CON SEDE EN LA CIUDAD DE MÉXICO",
    "SÉPTIMO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, CON SEDE EN LA CIUDAD DE MÉXICO",
    "OCTAVO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, CON SEDE EN LA CIUDAD DE MÉXICO",
    "NOVENO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, CON SEDE EN LA CIUDAD DE MÉXICO",
    "DÉCIMO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, CON SEDE EN LA CIUDAD DE MÉXICO",
    "DECIMOPRIMER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, CON SEDE EN LA CIUDAD DE MÉXICO",
    "DECIMOSEGUNDO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, CON SEDE EN LA CIUDAD DE MÉXICO",
    "DECIMOTERCER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, CON SEDE EN LA CIUDAD DE MÉXICO",
    "DECIMOCUARTO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, CON SEDE EN LA CIUDAD DE MÉXICO",
    "DECIMOQUINTO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, CON SEDE EN LA CIUDAD DE MÉXICO",
    "DECIMOSEXTO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, CON SEDE EN LA CIUDAD DE MÉXICO",
    "DECIMOSEPTIMO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, CON SEDE EN LA CIUDAD DE MÉXICO",
  ],
  "Coahuila de Zaragoza": [
    "QUINTO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE COAHUILA, CON SEDE EN TORREÓN",
    "SEXTO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE COAHUILA, CON SEDE EN TORREÓN",
    "SÉPTIMO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE COAHUILA, CON SEDE EN TORREÓN",
    "PRIMER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE COAHUILA, CON SEDE EN SALTILLO",
    "SEGUNDO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE COAHUILA, CON SEDE EN SALTILLO",
    "TERCER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE COAHUILA, CON SEDE EN SALTILLO",
    "CUARTO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE COAHUILA, CON SEDE EN SALTILLO",
  ],
  "Colima": [
    "TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES EN EL ESTADO DE COLIMA, CON SEDE EN COLIMA",
  ],
  "Durango": [
    "PRIMER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE DURANGO, CON SEDE EN DURANGO",
    "SEGUNDO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE DURANGO, CON SEDE EN DURANGO",
  ],
  "Estado de México": [
    "PRIMER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE MÉXICO, CON SEDE EN TOLUCA",
    "SEGUNDO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE MÉXICO, CON SEDE EN TOLUCA",
    "TERCER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE MÉXICO, CON SEDE EN TOLUCA",
    "CUARTO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE MÉXICO, CON SEDE EN NAUCALPAN DE JUÁREZ.",
    "QUINTO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE MÉXICO, CON SEDE EN NAUCALPAN DE JUÁREZ.",
    "SEXTO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE MÉXICO, CON SEDE EN NAUCALPAN DE JUÁREZ.",
    "SÉPTIMO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE MÉXICO, CON SEDE EN NAUCALPAN DE JUÁREZ.",
    "OCTAVO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE MÉXICO, CON SEDE EN NAUCALPAN DE JUÁREZ.",
    "NOVENO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE MÉXICO, CON SEDE EN NAUCALPAN DE JUÁREZ.",
    "DÉCIMO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE MÉXICO, CON SEDE EN NAUCALPAN DE JUÁREZ.",
    "DÉCIMO PRIMER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE MÉXICO, CON SEDE EN NAUCALPAN DE JUÁREZ",
  ],
  "Guanajuato": [
    "PRIMER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES EN EL ESTADO DE GUANAJUATO, CON SEDE EN GUANAJUATO",
    "SEGUNDO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES EN EL ESTADO DE GUANAJUATO, CON SEDE EN GUANAJUATO",
    "TERCER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES EN EL ESTADO DE GUANAJUATO, CON SEDE EN GUANAJUATO",
    "CUARTO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE GUANAJUATO, CON SEDE EN GUANAJUATO",
  ],
  "Guerrero": [
    "PRIMER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES EN EL ESTADO DE GUERRERO, CON SEDE EN ACAPULCO",
    "SEGUNDO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES EN EL ESTADO DE GUERRERO, CON SEDE EN ACAPULCO",
  ],
  "Hidalgo": [
    "PRIMER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE HIDALGO, CON SEDE EN PACHUCA",
    "SEGUNDO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE HIDALGO, CON SEDE EN PACHUCA",
    "TERCER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE HIDALGO, CON SEDE EN PACHUCA",
  ],
  "Jalisco": [
    "PRIMER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE JALISCO, CON SEDE EN ZAPOPAN",
    "SEGUNDO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE JALISCO, CON SEDE EN ZAPOPAN",
    "TERCER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE JALISCO, CON SEDE EN ZAPOPAN",
    "CUARTO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE JALISCO, CON SEDE EN ZAPOPAN",
    "QUINTO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE JALISCO, CON SEDE EN ZAPOPAN",
    "SEXTO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE JALISCO, CON SEDE EN ZAPOPAN",
    "SÉPTIMO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE JALISCO, CON SEDE EN ZAPOPAN",
    "OCTAVO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE JALISCO, CON SEDE EN ZAPOPAN",
  ],
  "Michoacán": [
    "PRIMER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE MICHOACÁN, CON SEDE EN MORELIA",
    "SEGUNDO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE MICHOACÁN, CON SEDE EN MORELIA",
  ],
  "Morelos": [
    "PRIMER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES EN EL ESTADO DE MORELOS, CON SEDE EN CUERNAVACA",
    "SEGUNDO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES EN EL ESTADO DE MORELOS, CON SEDE EN CUERNAVACA",
    "TERCER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES EN EL ESTADO DE MORELOS, CON SEDE EN CUERNAVACA",
  ],
  "Nayarit": [
    "TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES EN EL ESTADO DE NAYARIT, CON SEDE EN TEPIC",
  ],
  "Nuevo León": [
    "PRIMER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE NUEVO LEÓN, CON SEDE EN MONTERREY",
    "SEGUNDO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE NUEVO LEÓN, CON SEDE EN MONTERREY",
    "TERCER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE NUEVO LEÓN, CON SEDE EN MONTERREY",
    "CUARTO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE NUEVO LEÓN, CON SEDE EN MONTERREY",
    "QUINTO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE NUEVO LEÓN, CON SEDE EN MONTERREY",
    "SEXTO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE NUEVO LEÓN, CON SEDE EN MONTERREY",
    "SÉPTIMO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE NUEVO LEÓN, CON SEDE EN MONTERREY",
    "OCTAVO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE NUEVO LEÓN, CON SEDE EN MONTERREY",
    "NOVENO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE NUEVO LEÓN, CON SEDE EN MONTERREY",
    "DÉCIMO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE NUEVO LEÓN, CON SEDE EN MONTERREY",
  ],
  "Oaxaca": [
    "PRIMER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES EN EL ESTADO DE OAXACA, CON SEDE EN OAXACA",
    "SEGUNDO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES EN EL ESTADO DE OAXACA, CON SEDE EN OAXACA",
  ],
  "Puebla": [
    "PRIMER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES EN EL ESTADO DE PUEBLA, CON SEDE EN PUEBLA",
    "SEGUNDO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES EN EL ESTADO DE PUEBLA, CON SEDE EN PUEBLA",
    "TERCER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES EN EL ESTADO DE PUEBLA, CON SEDE EN PUEBLA",
    "CUARTO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES EN EL ESTADO DE PUEBLA, CON SEDE EN PUEBLA",
  ],
  "Querétaro": [
    "PRIMER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES EN EL ESTADO DE QUERÉTARO, CON SEDE EN QUERÉTARO",
    "SEGUNDO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES EN EL ESTADO DE QUERÉTARO, CON SEDE EN QUERÉTARO",
  ],
  "Quintana Roo": [
    "PRIMER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES EN EL ESTADO DE QUINTANA ROO, CON SEDE EN CANCÚN",
    "SEGUNDO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES EN EL ESTADO DE QUINTANA ROO, CON SEDE EN CANCÚN",
  ],
  "San Luis Potosí": [
    "PRIMER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE SAN LUIS POTOSÍ, CON SEDE EN SAN LUIS POTOSÍ.",
    "SEGUNDO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE SAN LUIS POTOSÍ, CON SEDE EN SAN LUIS POTOSÍ.",
    "TERCER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE SAN LUIS POTOSÍ, CON SEDE EN SAN LUIS POTOSÍ.",
  ],
  "Sinaloa": [
    "PRIMER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE SINALOA, CON SEDE EN CULIACÁN",
    "SEGUNDO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE SINALOA, CON SEDE EN CULIACÁN",
  ],
  "Sonora": [
    "PRIMER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES EN EL ESTADO DE SONORA, CON SEDE EN HERMOSILLO",
    "SEGUNDO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES EN EL ESTADO DE SONORA, CON SEDE EN HERMOSILLO",
  ],
  "Tabasco": [
    "PRIMER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE TABASCO, CON SEDE EN VILLAHERMOSA",
    "SEGUNDO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE TABASCO, CON SEDE EN VILLAHERMOSA",
    "TERCER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE TABASCO, CON SEDE EN VILLAHERMOSA",
    "CUARTO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE TABASCO, CON SEDE EN VILLAHERMOSA",
    "QUINTO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE TABASCO, CON SEDE EN VILLAHERMOSA",
    "SEXTO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE TABASCO, CON SEDE EN VILLAHERMOSA",
  ],
  "Tamaulipas": [
    "PRIMER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE TAMAULIPAS, CON SEDE EN CIUDAD VICTORIA",
    "CUARTO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE TAMAULIPAS, CON SEDE EN REYNOSA",
    "QUINTO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE TAMAULIPAS, CON SEDE EN REYNOSA",
    "SEGUNDO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE TAMAULIPAS, CON SEDE EN TAMPICO",
    "TERCER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE TAMAULIPAS, CON SEDE EN TAMPICO",
  ],
  "Tlaxcala": [
    "PRIMER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES EN EL ESTADO DE TLAXCALA, CON SEDE EN TLAXCALA",
    "SEGUNDO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES EN EL ESTADO DE TLAXCALA, CON SEDE EN TLAXCALA",
    "TERCER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES EN EL ESTADO DE TLAXCALA, CON SEDE EN TLAXCALA",
  ],
  "Veracruz": [
    "SEXTO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES EN EL ESTADO DE VERACRUZ, CON SEDE EN XALAPA",
    "SÉPTIMO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES EN EL ESTADO DE VERACRUZ, CON SEDE EN XALAPA",
    "OCTAVO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES EN EL ESTADO DE VERACRUZ, CON SEDE EN XALAPA",
    "NOVENO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES EN EL ESTADO DE VERACRUZ, CON SEDE EN XALAPA",
    "TERCER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES EN EL ESTADO DE VERACRUZ, CON SEDE EN VERACRUZ",
    "CUARTO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES EN EL ESTADO DE VERACRUZ, CON SEDE EN VERACRUZ",
    "QUINTO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES EN EL ESTADO DE VERACRUZ, CON SEDE EN VERACRUZ",
    "PRIMER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES EN EL ESTADO DE VERACRUZ, CON SEDE EN COATZACOALCOS",
    "SEGUNDO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES EN EL ESTADO DE VERACRUZ, CON SEDE EN COATZACOALCOS",
  ],
  "Yucatán": [
    "PRIMER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE YUCATÁN, CON SEDE EN MÉRIDA",
    "SEGUNDO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE YUCATÁN, CON SEDE EN MÉRIDA",
  ],
  "Zacatecas": [
    "PRIMER TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE ZACATECAS, CON SEDE EN ZACATECAS.",
    "SEGUNDO TRIBUNAL LABORAL FEDERAL DE ASUNTOS INDIVIDUALES, EN EL ESTADO DE ZACATECAS, CON SEDE EN ZACATECAS.",
  ],
};
// ---------------------------------------------------------------
// Selector de Tribunal (estado -> tribunal, con "Otro (especificar)") — ver
// EDITABLE_FIELDS ('tribunal', type:'tribunal'), TRIBUNALES_MX y
// TRIBUNALES_CUSTOM. El valor final sigue siendo un solo string plano (igual
// que antes, para no romper los datos ya capturados) — el widget de dos
// selects + texto libre es solo una ayuda para construirlo, guardado en un
// <input type="hidden" class="edit-field"> que el save genérico ya lee.
// (9 nov 2026: se quitó el campo 'junta' por separado -- las Juntas de
// Conciliación y Arbitraje ya no reciben asuntos nuevos desde la reforma
// laboral, así que un solo campo "Tribunal" basta. El campo 'junta' de la
// base de datos NO se borró -- expedientes viejos capturados ahí lo siguen
// usando de respaldo en todos los lugares que leen el tribunal (ver
// "k.tribunal || k.junta || ...").
// ---------------------------------------------------------------
function findTribunalEstado(nombre){
  if(!nombre) return '';
  for(const estado of ESTADOS_MX){
    const locales = TRIBUNALES_LOCALES_MX[estado] || [];
    const federales = TRIBUNALES_FEDERALES_MX[estado] || [];
    const custom = TRIBUNALES_CUSTOM[estado] || [];
    if(locales.includes(nombre) || federales.includes(nombre) || custom.includes(nombre)) return estado;
  }
  return '';
}
function tribunalOptionsHTML(estado, selected){
  if(!estado) return `<option value="">Elige un estado primero…</option>`;
  const locales = TRIBUNALES_LOCALES_MX[estado] || [];
  const federales = TRIBUNALES_FEDERALES_MX[estado] || [];
  const custom = (TRIBUNALES_CUSTOM[estado] || []).filter(n => !locales.includes(n) && !federales.includes(n));
  const opt = o => `<option value="${escapeHTML(o)}" ${selected===o?'selected':''}>${escapeHTML(o)}</option>`;
  let html = `<option value="">— Selecciona —</option>`;
  if(locales.length){
    html += `<optgroup label="Tribunales locales (estatales)">${locales.map(opt).join("")}</optgroup>`;
  } else {
    html += `<optgroup label="Tribunales locales (estatales)"><option value="" disabled>Aún no verificado — usa "Otro (especificar)"</option></optgroup>`;
  }
  if(federales.length){
    html += `<optgroup label="Tribunales / Juzgados Laborales Federales">${federales.map(opt).join("")}</optgroup>`;
  }
  if(custom.length){
    html += `<optgroup label="Agregados manualmente">${custom.map(opt).join("")}</optgroup>`;
  }
  html += `<option value="__otro__">Otro (especificar)…</option>`;
  return html;
}
function tribunalFieldHTML(f, actual){
  actual = actual || '';
  const matchedEstado = findTribunalEstado(actual);
  const isLegacyOtro = !!actual && !matchedEstado;
  const estadoOptions = `<option value="">— Estado —</option>` +
    ESTADOS_MX.map(e=>`<option value="${escapeHTML(e)}" ${matchedEstado===e?'selected':''}>${escapeHTML(e)}</option>`).join("");
  const selStyle = 'width:100%; padding:9px 11px; border:1px solid var(--border); border-radius:8px; background:var(--parchment); font-size:13px;';
  return `
    <div class="trib-widget" data-field="${f.key}">
      <input type="hidden" class="edit-field trib-hidden" data-field="${f.key}" value="${escapeHTML(actual)}">
      <select class="trib-estado-select" data-target="${f.key}" style="${selStyle} margin-bottom:6px;">${estadoOptions}</select>
      <select class="trib-tribunal-select" data-target="${f.key}" style="${selStyle}">${tribunalOptionsHTML(matchedEstado, matchedEstado ? actual : '')}</select>
      <input type="text" class="trib-otro-input" data-target="${f.key}" placeholder="Escribe el nombre exacto del tribunal" value="${isLegacyOtro ? escapeHTML(actual) : ''}" style="${selStyle} margin-top:6px; display:${isLegacyOtro ? 'block' : 'none'};">
      ${isLegacyOtro ? `<div style="font-size:11px; color:var(--gray); margin-top:4px;">Dato anterior sin estandarizar — elige un estado arriba para usar el catálogo, o deja el texto libre como está.</div>` : ''}
    </div>
  `;
}
function bindTribunalFieldEvents(){
  document.querySelectorAll('.trib-widget').forEach(widget=>{
    const hidden = widget.querySelector('.trib-hidden');
    const estadoSel = widget.querySelector('.trib-estado-select');
    const tribSel = widget.querySelector('.trib-tribunal-select');
    const otroInput = widget.querySelector('.trib-otro-input');
    estadoSel.addEventListener('change', ()=>{
      tribSel.innerHTML = tribunalOptionsHTML(estadoSel.value, '');
      otroInput.style.display = 'none';
      otroInput.value = '';
      hidden.value = '';
    });
    tribSel.addEventListener('change', ()=>{
      if(tribSel.value === '__otro__'){
        otroInput.style.display = 'block';
        otroInput.focus();
        hidden.value = otroInput.value.trim();
      } else {
        otroInput.style.display = 'none';
        otroInput.value = '';
        hidden.value = tribSel.value;
      }
    });
    otroInput.addEventListener('input', ()=>{ hidden.value = otroInput.value.trim(); });
  });
}
// Los tribunales escritos en "Otro" se suman al catálogo compartido para que
// dejen de ser texto libre la próxima vez — se llama desde saveCamposBtn.
async function persistTribunalesCustomNuevos(){
  const nuevos = [];
  document.querySelectorAll('.trib-widget').forEach(widget=>{
    const estadoSel = widget.querySelector('.trib-estado-select');
    const tribSel = widget.querySelector('.trib-tribunal-select');
    const hidden = widget.querySelector('.trib-hidden');
    if(tribSel && tribSel.value === '__otro__' && estadoSel.value && hidden.value){
      nuevos.push({estado: estadoSel.value, nombre: hidden.value});
    }
  });
  for(const n of nuevos){
    try{ await api('POST', 'tribunales_custom_add.php', n); }catch(e){ /* no bloquea el guardado del expediente */ }
  }
  if(nuevos.length) await loadTribunalesCustom();
}

function allCases(){ return CASES_DATA; }

// En la versión con MySQL cada expediente que llega del servidor ya trae el
// valor "efectivo" real (editar un campo hace UPDATE directo en la base) —
// ya no existe la distinción entre "dato importado" y "override manual".
function effectiveCase(raw){ return raw; }
function findCase(id){
  return allCases().find(c=>c.id===id) || null;
}

// ---------------------------------------------------------------
// Utilidades de fecha
// ---------------------------------------------------------------
function parseDate(s){
  if(!s) return null;
  const d = new Date(s + "T00:00:00");
  if(isNaN(d.getTime())) return null;
  return d;
}
function fmtDate(s){
  const d = parseDate(s);
  if(!d) return "—";
  return d.toLocaleDateString('es-MX', {day:'2-digit', month:'short', year:'numeric'});
}
function addDaysDate(d, n){ const r = new Date(d); r.setDate(r.getDate()+n); return r; }
function isoDate(d){ return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0"); }
function addMonthsDate(d, n){
  const r = new Date(d);
  const day = r.getDate();
  r.setMonth(r.getMonth()+n);
  // si el mes destino tiene menos días, JS ya hace roll-over; corregir a último día del mes destino si aplica
  if(r.getDate() !== day){ r.setDate(0); }
  return r;
}
function isWeekend(d){ const wd = d.getDay(); return wd===0 || wd===6; }
// Días inhábiles adicionales a sábado/domingo (descansos obligatorios Art. 74
// LFT + los que cada tribunal declare), cargados desde el servidor — ver
// pantalla "Días inhábiles" (Administrador) y api/dias_inhabiles_*.php.
let DIAS_INHABILES_SET = new Set();
function isDiaInhabil(d){ return DIAS_INHABILES_SET.has(isoDate(d)); }
function fmtMoney(n){
  if(n===null || n===undefined || isNaN(n)) return "—";
  return "$" + Number(n).toLocaleString('es-MX', {minimumFractionDigits:2, maximumFractionDigits:2});
}
function daysBetween(a,b){ return Math.round((b-a)/86400000); }

// ---------------------------------------------------------------
// Cómputo de prescripción — Art. 516 a 521 LFT
// ---------------------------------------------------------------
// ---------------------------------------------------------------
// Salarios caídos e intereses — Art. 48 LFT (reforma D.O.F. 30-nov-2012).
// Si no se acredita la causa del despido, el trabajador tiene derecho a los
// salarios vencidos desde la fecha del despido hasta por un tope máximo de
// 12 meses. Si al cumplirse ese plazo el juicio no ha concluido, se generan
// además intereses del 2% mensual, capitalizables, sobre el importe de 15
// meses de salario. Criterio del despacho (Lic. Rubén, 29-nov-2026): interés
// SIMPLE (2% de los 15 meses por cada mes), que se suma al momento del pago. Solo aplica cuando ya hay demanda presentada (etapa
// "juicio"), pues antes no existe controversia judicial que los genere.
// ---------------------------------------------------------------
// Resuelve qué salario diario integrado usar para cualquier cálculo basado
// en SDI (salarios caídos, indemnización constitucional): si no hay uno
// capturado, se usa el salario diario simple como aproximación; si el
// capturado es muy distinto al salario diario (fuera de 0.95x-1.5x, rango
// razonable considerando las partes proporcionales de aguinaldo y prima
// vacacional), se trata como un dato mal capturado y también se usa el
// salario diario simple, para no arrastrar el error a ningún cálculo.
function resolveSdi(kase){
  const sdiReal = kase.sdi != null;
  let sdiUsado = sdiReal ? kase.sdi : kase.salario_diario;
  let sdiSospechoso = false;
  if(sdiReal && kase.salario_diario!=null && kase.salario_diario>0){
    const ratio = kase.sdi / kase.salario_diario;
    if(ratio > 1.5 || ratio < 0.95){
      sdiSospechoso = true;
      sdiUsado = kase.salario_diario;
    }
  }
  return {sdiUsado, sdiReal, sdiSospechoso};
}

function computeSalariosCaidos(kase){
  if(caseStage(kase) !== 'juicio') return null;
  const fb = parseDate(kase.fecha_baja);
  const {sdiUsado, sdiReal, sdiSospechoso} = resolveSdi(kase);
  if(!fb || sdiUsado==null) return null;
  const meta = getMeta(kase.id);
  const start = addDaysDate(fb, 1);
  const capDate = addMonthsDate(start, 12); // tope de 12 meses (Art. 48, párrafo 2)
  const sentenciaFecha = meta.etapas.sentencia && meta.etapas.sentencia.fecha ? parseDate(meta.etapas.sentencia.fecha) : null;
  const today = new Date(); today.setHours(0,0,0,0);
  const refDate = sentenciaFecha || today;
  const finalDate = refDate < capDate ? refDate : capDate;
  const diasCaidos = Math.max(0, daysBetween(start, finalDate) + 1);
  const salariosCaidos = sdiUsado * diasCaidos;

  let intereses = 0, mesesIntereses = 0, baseIntereses = 0;
  const excedioTope = refDate > capDate;
  if(excedioTope){
    mesesIntereses = Math.max(0, Math.floor(daysBetween(capDate, refDate) / 30));
    baseIntereses = sdiUsado * 30 * 15; // "importe de quince meses de salario"
    intereses = mesesIntereses>0 ? baseIntereses * 0.02 * mesesIntereses : 0; // 2% mensual simple (criterio del despacho)
  }
  return {diasCaidos, salariosCaidos, capDate, refDate, excedioTope, mesesIntereses, baseIntereses, intereses,
    sdiReal, sdiUsado, sdiSospechoso, total: salariosCaidos + intereses};
}

// ---------------------------------------------------------------
// Cálculo de liquidación (indemnización constitucional + prestaciones
// proporcionales) — antes estos montos se capturaban a mano en "Editar
// datos"; ahora se calculan siempre a partir de fecha de ingreso, fecha de
// baja y salario, con las mismas fórmulas que la calculadora pública del
// despacho, para que nadie tenga que hacer la aritmética y el resultado sea
// consistente en todo el sistema. Todos los asuntos de este despacho son de
// despido (nunca renuncia), así que la prima de antigüedad siempre procede,
// sin el requisito de 15 años de servicio que aplicaría en una renuncia.
// ---------------------------------------------------------------
function completedYearsLFT(ing, baj){
  let y = baj.getFullYear() - ing.getFullYear();
  const a = new Date(baj.getFullYear(), ing.getMonth(), ing.getDate());
  if(baj < a) y--;
  return Math.max(0, y);
}
function lastAnniversaryLFT(ing, baj){
  const cy = completedYearsLFT(ing, baj);
  return new Date(ing.getFullYear()+cy, ing.getMonth(), ing.getDate());
}
// Tabla de vacaciones del art. 76 LFT (reforma DOF 27-12-2022): 12, 14, 16,
// 18, 20 días y +2 por cada quinquenio adicional a partir del 6° año.
function vacDaysLFT(y){
  if(y<=0) return 0;
  return y<=5 ? 10+2*y : 20+2*Math.ceil((y-5)/5);
}
// Días de vacaciones de años anteriores que TODAVÍA no prescriben: cada
// periodo anual prescribe 18 meses después de su aniversario (Art. 516 LFT,
// criterio de la Segunda Sala SCJN 2a./J. 1/97 — el año del 516 corre al
// vencer los 6 meses del 81, contados desde cada aniversario).
function maxVacNoPrescritoLFT(ing, baj){
  const cy = completedYearsLFT(ing, baj);
  let tot = 0, per = [];
  for(let i=cy; i>=1; i--){
    const A = new Date(ing.getFullYear()+i, ing.getMonth(), ing.getDate());
    if(baj < addMonthsDate(A, 18)){ tot += vacDaysLFT(i); per.push(i); } else break;
  }
  return {tot, per};
}

function computeLiquidacion(kase){
  const ing = parseDate(kase.fecha_ingreso);
  const baj = parseDate(kase.fecha_baja);
  const sd = kase.salario_diario;
  if(!ing || !baj || !sd || baj < ing) return null;

  const {sdiUsado: sdi, sdiReal, sdiSospechoso} = resolveSdi(kase);
  const antigDias = daysBetween(ing, baj) + 1;
  const aniosDec = antigDias / 365;
  const cy = completedYearsLFT(ing, baj);

  // Salarios devengados pendientes de pago (art. 82): días ya trabajados
  // que no se pagaron antes de la baja. Es un dato que solo el despacho
  // conoce (no se puede derivar de fecha/salario), así que se captura en
  // "Editar datos"; si tiene más de un año de antigüedad, se avisa que
  // parte podría estar prescrita (Art. 516).
  const diasDevengados = kase.dias_salarios_devengados > 0 ? kase.dias_salarios_devengados : 0;
  const salariosDevengadosMonto = diasDevengados * sd;
  let devengadosPosibleprescripcion = false;
  if(diasDevengados > 0 && kase.fecha_desde_salarios_devengados){
    const desde = parseDate(kase.fecha_desde_salarios_devengados);
    if(desde && daysBetween(desde, baj) > 365) devengadosPosibleprescripcion = true;
  }

  // Aguinaldo proporcional (art. 87) — mínimo de ley 15 días, o los días
  // pactados si el despacho capturó un contrato con un aguinaldo mayor.
  const aguinaldoDiasBase = kase.aguinaldo_dias_pactados > 0 ? kase.aguinaldo_dias_pactados : 15;
  const yearStart = new Date(baj.getFullYear(), 0, 1);
  const aguStart = ing > yearStart ? ing : yearStart;
  const aguDias = daysBetween(aguStart, baj) + 1;
  const aguinaldoDias = aguinaldoDiasBase * (aguDias/365);
  const aguinaldoMonto = aguinaldoDias * sd;

  // Vacaciones proporcionales del periodo en curso (arts. 76 y 79) — siempre
  // exigibles a la baja, sin importar el motivo de la separación.
  const anniv = lastAnniversaryLFT(ing, baj);
  const diasCurso = daysBetween(anniv, baj);
  const vacEnt = vacDaysLFT(cy+1);
  const vacacionesDiasProp = vacEnt * (diasCurso/365);

  // Vacaciones de periodos anteriores no disfrutadas, hasta el máximo no
  // prescrito (ver maxVacNoPrescritoLFT arriba).
  const vacNoPrescrito = maxVacNoPrescritoLFT(ing, baj);
  const vacAntPedidos = kase.dias_vacaciones_anteriores_reclamados > 0 ? kase.dias_vacaciones_anteriores_reclamados : 0;
  const vacAntDias = Math.min(vacAntPedidos, vacNoPrescrito.tot);
  const vacAntExcedePrescripcion = vacAntPedidos > vacNoPrescrito.tot;

  const vacacionesDias = vacacionesDiasProp + vacAntDias;
  const vacacionesMonto = vacacionesDias * sd;

  // Prima vacacional — mínimo de ley, 25% sobre el total de vacaciones
  // cubiertas (proporcionales + de años anteriores) (art. 80), salvo que el
  // despacho haya capturado un porcentaje mayor pactado por contrato.
  const primaVacacionalPct = kase.prima_vacacional_pct_pactada > 25 ? kase.prima_vacacional_pct_pactada : 25;
  const primaVacacionalMonto = vacacionesMonto * (primaVacacionalPct/100);

  // Prima de antigüedad — 12 días por año, con base topada a 2x el salario
  // mínimo diario vigente (art. 162). Siempre procede: en este despacho el
  // motivo de la separación siempre es el despido, nunca la renuncia (que
  // exigiría 15+ años de servicio).
  // Criterio del despacho (14-nov-2026): tope con el salario mínimo vigente
  // a la FECHA DEL DESPIDO (Arts. 162-II y 486 LFT), no el actual.
  const topePrima = 2 * salarioMinimoEnFecha(kase.fecha_baja);
  const primaTopada = sd > topePrima;
  const basePrima = Math.min(sd, topePrima);
  const primaAntiguedad = 12 * aniosDec * basePrima;

  // Indemnización constitucional — 90 días de salario diario integrado
  // (arts. 48 y 50, fracc. II).
  const indemnizacion90 = 90 * sdi;

  // Prestaciones adicionales capturadas a mano (p.ej. fondo de ahorro
  // pactado por contrato) — no forman parte del cálculo estándar de ley,
  // se suman tal cual el despacho las capturó en "Cálculo de liquidación".
  const meta = getMeta(kase.id);
  const prestacionesExtra = (meta.prestaciones_extra || []).filter(p => p && p.concepto);
  const prestacionesExtraTotal = prestacionesExtra.reduce((s,p)=> s + (parseFloat(p.monto) || 0), 0);

  const totalFiniquito = salariosDevengadosMonto + aguinaldoMonto + vacacionesMonto + primaVacacionalMonto + primaAntiguedad + prestacionesExtraTotal;
  const total90 = totalFiniquito + indemnizacion90;

  return {
    antigDias, aniosDec, cy,
    diasDevengados, salariosDevengadosMonto, devengadosPosibleprescripcion,
    aguinaldoDiasBase, aguinaldoDias, aguinaldoMonto,
    vacacionesDiasProp, vacAntDias, vacAntPedidos, vacAntExcedePrescripcion, vacNoPrescrito,
    vacacionesDias, vacacionesMonto,
    primaVacacionalMonto, primaVacacionalPct,
    primaAntiguedad, primaTopada, topePrima,
    indemnizacion90, sdiUsado: sdi, sdiReal, sdiSospechoso,
    prestacionesExtra, prestacionesExtraTotal,
    totalFiniquito, total90,
  };
}

// Plazo de prescripción: 60 días naturales corridos, contados uno por uno
// desde el día siguiente a la separación (no "2 meses de fecha a fecha" —
// esa variante puede dar 59 a 62 días según los meses que abarque, un día
// de diferencia real que ya causó una prescripción mal calculada). Mientras
// dura la conciliación prejudicial el plazo se suspende: los días desde que
// se presenta la solicitud hasta que se levanta la constancia de no
// conciliación (ambos inclusive) no cuentan, y el conteo se reanuda al día
// siguiente de la constancia.
function computePrescripcion(kase){
  const fb = parseDate(kase.fecha_baja);
  if(!fb) return null;
  const plazo = tipoAsuntoPlazo(kase);
  const start = addDaysDate(fb, 1); // corre a partir del día siguiente al hecho generador

  // Vencimiento sin contar la suspensión por conciliación: días naturales
  // exactos según el tipo de asunto (ver TIPO_ASUNTO_PLAZOS).
  const naiveDeadline = addDaysDate(start, plazo.dias - 1);

  const {inicio, constancia} = fechasConciliacionEfectivas(kase);
  const ci = parseDate(inicio);
  const today = new Date(); today.setHours(0,0,0,0);

  // Los días que el asunto pasó en conciliación no cuentan para el plazo —
  // basta con recorrer el vencimiento "sin suspensión" hacia adelante
  // exactamente esos días.
  let deadline = naiveDeadline, suspensionDays = 0;
  if(ci){
    const cf = parseDate(constancia);
    const suspEnd = cf ? cf : today; // si aún no hay constancia, estimado provisional a hoy
    suspensionDays = Math.max(0, daysBetween(ci, suspEnd) + 1); // ci..suspEnd, ambos inclusive, no cuentan
    deadline = addDaysDate(naiveDeadline, suspensionDays);
  }
  // Si concluye en día inhábil (sáb/dom), se traslada al día hábil siguiente (simplificación:
  // no incorpora el calendario oficial de días inhábiles de cada Tribunal/Centro, solo fines de semana).
  let adjustedForWeekend = false;
  while(isWeekend(deadline)){ deadline = addDaysDate(deadline,1); adjustedForWeekend = true; }

  const daysLeft = daysBetween(today, deadline);
  return {
    start, deadline, suspensionDays, daysLeft, adjustedForWeekend, plazo,
    enConciliacion: !!(ci && !kase.fecha_constancia)
  };
}

function addBusinessDays(start, n){
  let d = new Date(start), count = 0;
  while(count < n){
    if(!isWeekend(d) && !isDiaInhabil(d)) count++;
    if(count < n) d = addDaysDate(d,1);
  }
  return d;
}

// Amparo directo laboral — Art. 17, párrafo primero, de la Ley de Amparo: 15 días
// hábiles, contados a partir del día siguiente a que surta efectos la notificación
// de la sentencia/laudo definitivo (Art. 22 Ley de Amparo). addBusinessDays ya
// descuenta también los días inhábiles capturados en "Días inhábiles" — aun así,
// verifica el vencimiento con el calendario oficial del Tribunal Colegiado antes
// de un plazo crítico.
function computeAmparoDeadline(meta){
  const fn = parseDate(meta.amparo_fecha_notif);
  if(!fn) return null;
  const start = addDaysDate(fn,1);
  const deadline = addBusinessDays(start, 15);
  const today = new Date(); today.setHours(0,0,0,0);
  return {deadline, daysLeft: daysBetween(today, deadline)};
}

// ---------------------------------------------------------------
// Etapas del procedimiento ordinario laboral (Título Catorce, Cap. XVII
// LFT, reforma D.O.F. 01-mayo-2019) — bitácora editable por el abogado.
// Cuando el abogado marca una etapa como cumplida, el sistema recalcula
// automáticamente la prescripción y detecta si el asunto se "atoró"
// (venció el plazo legal de la siguiente etapa sin que se haya marcado).
// ---------------------------------------------------------------
const ETAPAS_DEF = [
  {key:'conciliacion_prejudicial', label:'Conciliación prejudicial', fundamento:''},
  {key:'conciliacion_solicitada', label:'Solicitud de conciliación presentada', fundamento:'Art. 684-B LFT'},
  {key:'conciliacion_primer_citatorio', label:'Conciliación prejudicial (Primer citatorio)', fundamento:'Art. 684-B LFT', conHora:true},
  {key:'conciliacion_segundo_citatorio', label:'Conciliación prejudicial (Segundo citatorio)', fundamento:'Art. 684-B LFT', conHora:true},
  {key:'conciliacion_convenio', label:'Convenio', fundamento:'Acuerdo entre las partes ante el Centro de Conciliación'},
  {key:'constancia_no_conciliacion', label:'Constancia de no conciliación recibida', fundamento:'Arts. 684-C y 521-III LFT', plazoDesdeEtapa:'conciliacion_solicitada', plazoDias:45, plazoTipo:'naturales', plazoLabel:'La conciliación dura hasta 45 días naturales (Art. 684-C LFT)'},
  {key:'demanda_presentada', label:'Demanda presentada ante el Tribunal', fundamento:'Art. 871 LFT', plazoLabel:'Debe presentarse antes de que venza la prescripción (ver pestaña Prescripción)'},
  {key:'prevencion', label:'Prevención (el Tribunal previno por defectos u omisiones en la demanda)', fundamento:'Art. 873 LFT', plazoDesdeEtapa:'demanda_presentada', plazoDias:3, plazoTipo:'habiles', plazoLabel:'Solo aplica si el Tribunal previno la demanda; el actor debe desahogarla dentro de los 3 días siguientes a la notificación (Art. 873 LFT). Si no hubo prevención, deja esta etapa en blanco y continúa con "Demanda admitida".'},
  {key:'demanda_admitida', label:'Demanda admitida', fundamento:'Art. 873 LFT', plazoDesdeEtapa:'demanda_presentada', plazoDias:3, plazoTipo:'habiles', plazoLabel:'El Tribunal admite dentro de los 3 días siguientes a que se le turne, o a que se desahogue la prevención si la hubo (Art. 873 LFT)'},
  {key:'emplazamiento', label:'Emplazamiento a la demandada realizado', fundamento:'Art. 873-A LFT', plazoDesdeEtapa:'demanda_admitida', plazoDias:5, plazoTipo:'habiles', plazoLabel:'El Tribunal emplaza dentro de los 5 días siguientes a la admisión (Art. 873-A LFT)'},
  {key:'contestacion_recibida', label:'Contestación de demanda recibida', fundamento:'Art. 873-A LFT', plazoDesdeEtapa:'emplazamiento', plazoDias:15, plazoTipo:'habiles', plazoLabel:'La demandada contesta dentro de los 15 días siguientes al emplazamiento (Art. 873-A LFT)'},
  {key:'objeciones_replica', label:'Objeciones y réplica del actor presentadas', fundamento:'Art. 873-B LFT', plazoDesdeEtapa:'contestacion_recibida', plazoDias:8, plazoTipo:'habiles', plazoLabel:'El actor objeta pruebas y formula réplica dentro de los 8 días siguientes al traslado de la contestación (Art. 873-B LFT)'},
  {key:'contrarreplica', label:'Contrarréplica de la demandada presentada', fundamento:'Art. 873-C LFT', plazoDesdeEtapa:'objeciones_replica', plazoDias:5, plazoTipo:'habiles', plazoLabel:'La demandada contrarreplica dentro de los 5 días siguientes al traslado de la réplica (Art. 873-C LFT)'},
  {key:'manifestaciones_3dias', label:'Manifestaciones sobre pruebas nuevas (si las hubo en la contrarréplica)', fundamento:'Art. 873-C LFT', plazoDesdeEtapa:'contrarreplica', plazoDias:3, plazoTipo:'habiles', plazoLabel:'Solo aplica si la demandada ofreció pruebas nuevas en su contrarréplica; el actor tiene 3 días para manifestarse (Art. 873-C LFT)'},
  {key:'audiencia_preliminar', label:'Audiencia preliminar', fundamento:'Arts. 873-E a 873-G LFT', plazoDesdeEtapa:'contrarreplica', plazoDias:10, plazoTipo:'habiles', plazoLabel:'El Tribunal la fija dentro de los 10 días siguientes a que concluya la fase escrita (Art. 873-C LFT)', conHora:true},
  {key:'audiencia_juicio', label:'Audiencia de juicio', fundamento:'Arts. 873-H a 891 LFT', conHora:true},
  {key:'sentencia', label:'Sentencia / laudo emitido', fundamento:'Art. 873-J LFT'},
  {key:'amparo_directo', label:'Amparo directo presentado (si procede)', fundamento:'Art. 17 Ley de Amparo — 15 días hábiles desde la notificación de la sentencia', plazoDesdeEtapa:'sentencia', plazoDias:15, plazoTipo:'habiles', plazoLabel:'Captura la fecha de notificación de la sentencia en la pestaña "Amparo" para un cómputo exacto del plazo'},
  // (7-dic-2026, decisión del Lic., caso 427/2024): el asunto sigue después del amparo. Sin plazo automático.
  {key:'amparo_resuelto', label:'Amparo resuelto / ejecutoria recibida', fundamento:'Resolución del Tribunal Colegiado'},
  {key:'ejecucion', label:'Ejecución de sentencia', fundamento:'Título Quince, Arts. 939 y siguientes LFT (requerimiento de pago, reinstalación, embargo)'},
];

function etapaExpectedDeadline(def, fechaAnterior){
  const f = parseDate(fechaAnterior);
  if(!f || !def.plazoDias) return null;
  const start = addDaysDate(f,1);
  return def.plazoTipo === 'habiles' ? addBusinessDays(start, def.plazoDias) : addDaysDate(start, def.plazoDias-1);
}

// Recorre la bitácora de etapas y detecta si el asunto lleva más tiempo del
// plazo legal esperado sin que se haya registrado la siguiente etapa.
// Determina en qué etapa procesal se encuentra el asunto AHORA MISMO y desde
// qué fecha, combinando la bitácora manual (si el abogado la llenó) con lo que
// ya se puede inferir del estatus/fechas importados — para que el informe
// funcione aunque el abogado no haya tocado la pestaña de Etapas.
const AUDIENCIA_LABEL_CLIENTE = {
  audiencia_preliminar: 'Audiencia preliminar — donde se organiza tu caso y se admiten las pruebas',
  audiencia_juicio: 'Audiencia de juicio — donde se presentan las pruebas',
  // Bug real encontrado por el usuario (11 nov 2026): un citatorio de
  // conciliación agendado (ej. "audiencia de conciliación" de Veronica
  // Gabriela) nunca aparecía en ningún lado de Agenda -- proximaAudiencia()
  // solo revisaba audiencia_preliminar/juicio, y "Etapas del juicio" ni
  // siquiera ofrecía un campo de "Fecha agendada" para estos 2 (ver
  // esAudiencia más abajo), solo la fecha en que ya se celebró.
  conciliacion_primer_citatorio: 'Conciliación prejudicial — primer citatorio',
  conciliacion_segundo_citatorio: 'Conciliación prejudicial — segundo citatorio',
};

// Revisa si hay una audiencia o citatorio de conciliación agendado que
// todavía no se ha celebrado, para avisarle al cliente y al abogado con
// anticipación.
function proximaAudiencia(kase){
  const meta = getMeta(kase.id);
  const candidatas = ['audiencia_preliminar','audiencia_juicio','conciliacion_primer_citatorio','conciliacion_segundo_citatorio']
    .map(key=>{
      const e = meta.etapas[key];
      if(!e || e.fecha || !e.fecha_programada) return null; // ya celebrada, o sin fecha agendada
      return {key, fecha: e.fecha_programada, hora: e.hora || null, label: AUDIENCIA_LABEL_CLIENTE[key]};
    })
    .filter(Boolean)
    .sort((a,b)=> a.fecha.localeCompare(b.fecha));
  return candidatas[0] || null;
}

// TODAS las audiencias/citatorios con fecha agendada, SIN excluir las ya
// celebradas (a diferencia de proximaAudiencia(), que solo busca "la
// próxima pendiente" para el resto del sistema -- mensajes de WhatsApp al
// cliente, etc.). Uso exclusivo del calendario visual (11 nov 2026,
// pedido explícito del usuario: "aunque ya se haya celebrado quiero que
// se muestren en agenda" -- el calendario se comporta como Google
// Calendar, un registro de lo agendado, no solo lo pendiente).
function audienciasParaCalendario(kase){
  const meta = getMeta(kase.id);
  return ['audiencia_preliminar','audiencia_juicio','conciliacion_primer_citatorio','conciliacion_segundo_citatorio']
    .map(key=>{
      const e = meta.etapas[key];
      if(!e || !e.fecha_programada) return null;
      return {key, fecha: e.fecha_programada, hora: e.hora || null, label: AUDIENCIA_LABEL_CLIENTE[key]};
    })
    .filter(Boolean);
}

// Citatorios/audiencias con "Fecha agendada" cuyo día ya pasó sin que se
// haya registrado ni la fecha en que se celebraron ni una fecha agendada
// más reciente -- hueco real confirmado el 15 nov 2026 (expediente de
// Lizbeth Diaz Almazo vs Servicio Postal Mexicano): estancadoInfo() (el
// único detector de "atraso" que existía) nunca mira fecha_programada,
// solo el plazo legal de la SIGUIENTE etapa sin fecha -- y varias etapas
// de este tipo (conciliacion_primer_citatorio/segundo_citatorio) NI
// SIQUIERA tienen un plazoDias propio en ETAPAS_DEF (son eventos
// agendados, no plazos legales), así que podían pasar semanas sin que el
// sistema avisara nada aunque la fecha agendada ya hubiera pasado -- solo
// se notaba si alguien abría el Informe Ejecutivo a mano. Devuelve un
// arreglo (puede haber más de una etapa en este estado a la vez, aunque
// sea raro) -- nunca corrige nada solo, solo lo señala.
function citasAgendadasVencidasInfo(kase){
  const meta = getMeta(kase.id);
  const hoy = new Date(); hoy.setHours(0,0,0,0);
  const out = [];
  ['conciliacion_primer_citatorio','conciliacion_segundo_citatorio','audiencia_preliminar','audiencia_juicio'].forEach(key=>{
    const e = meta.etapas[key];
    if(!e || !e.fecha_programada || e.fecha) return; // sin fecha agendada, o ya se celebró
    const programada = parseDate(e.fecha_programada);
    if(!programada || programada >= hoy) return; // todavía no llega -- no es atraso
    const def = ETAPAS_DEF.find(d=>d.key===key);
    out.push({etapaKey:key, label: def ? def.label : key, fechaProgramada: e.fecha_programada, diasAtraso: daysBetween(programada, hoy)});
  });
  return out;
}

// Revisa si hay un pago de convenio programado que todavía no se cobra, para
// avisarle al trabajador (y al abogado) con anticipación.
// ---------------------------------------------------------------
// Aviso al cliente por WhatsApp con el avance de su asunto. No es un envío
// silencioso (eso requeriría la API de WhatsApp Business y un servidor
// propio) — abre WhatsApp con el mensaje ya redactado, listo para que el
// abogado solo presione enviar.
// ---------------------------------------------------------------
function telefonoWhatsApp(telefono){
  if(!telefono) return null;
  let texto = String(telefono);
  // si el dato distingue un número de WhatsApp explícitamente (ej. "Llamadas 55... Whats 720...")
  // priorizar ese, ya que puede ser distinto al número de llamadas
  const iWhats = texto.search(/whats/i);
  if(iWhats >= 0) texto = texto.slice(iWhats);
  let digits = texto.replace(/\D/g,'');
  if(digits.length > 13) digits = digits.slice(-10); // por si quedaron pegados varios números
  if(digits.length === 10) digits = '52' + digits;
  if(digits.length < 12 || digits.length > 13) return null;
  return digits;
}

function mensajeWhatsAppCliente(kase){
  const estado = clienteEstadoInfo(kase);
  const aud = proximaAudiencia(kase);
  const pago = proximoPago(kase);
  let msg = `Hola ${kase.actor ? kase.actor.split(' ')[0] : ''}, te escribo del despacho Expertos Laborales para contarte cómo va tu asunto:\n\n`;
  msg += `📌 ${estado.label}\n`;
  if(estado.siguiente) msg += `\n¿Qué sigue? ${estado.siguiente}\n`;
  if(aud) msg += `\n📅 Audiencia programada: ${fmtDate(aud.fecha)} (${aud.label})\n`;
  if(pago) msg += `\n💰 Pago programado: ${fmtDate(pago.fecha)}${pago.hora? ' a las '+pago.hora+' hrs':''}${pago.monto!=null? ' — '+fmtMoney(pago.monto):''}\n`;
  msg += `\nCualquier duda, quedo al pendiente.`;
  return msg;
}

function abrirWhatsAppCliente(kase){
  const tel = telefonoWhatsApp(kase.telefono);
  if(!tel){
    alert('No hay un teléfono capturado (o el formato no es válido) para este cliente. Captúralo en "Editar datos" para poder avisarle por WhatsApp.');
    return;
  }
  const msg = mensajeWhatsAppCliente(kase);
  const url = 'https://wa.me/' + tel + '?text=' + encodeURIComponent(msg);
  window.open(url, '_blank');
}

function proximoPago(kase){
  if(!tieneConvenio(kase)) return null;
  const meta = getMeta(kase.id);
  const pagos = meta.pagos || [];
  const pendientes = pagos.filter(p=>!p.cobrado && p.fecha).sort((a,b)=> a.fecha.localeCompare(b.fecha));
  if(!pendientes.length) return null;
  const prox = pendientes[0];
  const montoProx = prox.monto && !isNaN(parseFloat(prox.monto)) ? parseFloat(prox.monto) : null;
  return {fecha: prox.fecha, hora: horaCorta(prox.hora), monto: montoProx, montoAproximado: montoProx==null};
}

function etapaActualInfo(kase){
  const meta = getMeta(kase.id);
  // 1) si hay etapas marcadas manualmente, usar la más avanzada
  let ultimaIdx = -1;
  for(let i=0;i<ETAPAS_DEF.length;i++){
    if(meta.etapas[ETAPAS_DEF[i].key] && meta.etapas[ETAPAS_DEF[i].key].fecha) ultimaIdx = i;
  }
  if(ultimaIdx >= 0){
    const def = ETAPAS_DEF[ultimaIdx];
    return {label: def.label, fundamento: def.fundamento, fecha: meta.etapas[def.key].fecha, origen: 'bitácora del abogado'};
  }
  // 2) si no, inferir a partir del estatus/fechas del expediente
  const stage = caseStage(kase);
  if(stage === 'pagado') return {label:'Convenio pagado — asunto concluido', fundamento:'Estatus del expediente', fecha: kase.fecha_baja, origen:'estatus importado'};
  if(stage === 'desistio') return {label:'Cliente desistió — asunto concluido', fundamento:'Estatus del expediente', fecha: kase.fecha_baja, origen:'estatus importado'};
  if(stage === 'convenio') return {label:'Convenio pactado, pendiente de cobro', fundamento:'Nota del expediente', fecha: null, origen:'nota del expediente'};
  if(stage === 'juicio') return {label:'En juicio ante el Tribunal (demanda presentada)', fundamento:'Art. 871 LFT', fecha: kase.fecha_baja, origen:'estatus importado (sin fecha exacta de demanda registrada)'};
  if(stage === 'constancia_demanda') return {label:'Constancia de no conciliación recibida — pendiente presentar demanda', fundamento:'Art. 871 LFT', fecha: kase.fecha_constancia, origen:'estatus importado'};
  if(kase.fecha_inicio_conciliacion) return {label:'En conciliación prejudicial', fundamento:'Art. 684-B LFT', fecha: kase.fecha_inicio_conciliacion, origen:'estatus importado'};
  return {label:'Despido registrado — pendiente iniciar conciliación', fundamento:'Art. 684-B LFT', fecha: kase.fecha_baja, origen:'estatus importado'};
}

function estancadoInfo(kase){
  const meta = getMeta(kase.id);
  let lastIdx = -1;
  for(let i=0;i<ETAPAS_DEF.length;i++){
    if(meta.etapas[ETAPAS_DEF[i].key] && meta.etapas[ETAPAS_DEF[i].key].fecha) lastIdx = i;
  }
  if(lastIdx === -1 || lastIdx === ETAPAS_DEF.length-1) return null;
  // "Convenio" y "Constancia de no conciliación" son dos resultados
  // ALTERNATIVOS y excluyentes de la conciliación (o se llega a un
  // acuerdo, o se agota sin él) -- nunca un paso seguido del otro. Sin
  // este corte, el arreglo siguiente en ETAPAS_DEF (que solo refleja
  // orden de captura, no una secuencia obligatoria) hacía que el sistema
  // esperara una Constancia de no conciliación después de un Convenio ya
  // alcanzado, lo cual no aplica.
  if(ETAPAS_DEF[lastIdx].key === 'conciliacion_convenio') return null;
  const next = ETAPAS_DEF[lastIdx+1];
  if(!next.plazoDias) return null;
  const lastFecha = meta.etapas[ETAPAS_DEF[lastIdx].key].fecha;
  const expected = etapaExpectedDeadline(next, lastFecha);
  if(!expected) return null;
  const today = new Date(); today.setHours(0,0,0,0);
  if(today > expected){
    return {ultima: ETAPAS_DEF[lastIdx].label, siguiente: next.label, siguienteKey: next.key, expected, diasAtraso: daysBetween(expected, today)};
  }
  return null;
}

// Fechas efectivas de conciliación/constancia: la bitácora manual de
// etapas tiene prioridad sobre el dato importado de la hoja de cálculo,
// porque refleja el seguimiento real y más reciente del abogado.
function fechasConciliacionEfectivas(kase){
  const meta = getMeta(kase.id);
  const inicio = (meta.etapas.conciliacion_solicitada && meta.etapas.conciliacion_solicitada.fecha) || kase.fecha_inicio_conciliacion;
  const constancia = (meta.etapas.constancia_no_conciliacion && meta.etapas.constancia_no_conciliacion.fecha) || kase.fecha_constancia;
  return {inicio, constancia};
}

// ---------------------------------------------------------------
// Generación de demanda por combinación de correspondencia. La plantilla
// se basa en el formato de demanda que proporcionó el despacho y es
// editable por el Administrador. Los {{tags}} se sustituyen con los datos
// capturados de cada asunto.
// ---------------------------------------------------------------
const MESES_ES = ['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'];
const DIAS_ES_CORTO = ['dom','lun','mar','mié','jue','vie','sáb'];
// 'T00:00:00' evita que el navegador interprete la fecha en UTC y se
// recorra un día en zonas con offset negativo (México).
function diaSemanaCorto(fechaYMD){
  return DIAS_ES_CORTO[new Date(fechaYMD + 'T00:00:00').getDay()];
}
function fechaLetras(iso){
  const d = parseDate(iso);
  if(!d) return '____________';
  return `${d.getDate()} de ${MESES_ES[d.getMonth()]} de ${d.getFullYear()}`;
}

// Conversor de números a letras en español, para cantidades en pesos como
// se acostumbra en documentos legales ("nueve mil trescientos pesos 00/100 M.N.").
const UNIDADES = ['','uno','dos','tres','cuatro','cinco','seis','siete','ocho','nueve','diez',
  'once','doce','trece','catorce','quince','dieciséis','diecisiete','dieciocho','diecinueve','veinte'];
const DECENAS = ['','','veinte','treinta','cuarenta','cincuenta','sesenta','setenta','ochenta','noventa'];
const CENTENAS = ['','ciento','doscientos','trescientos','cuatrocientos','quinientos','seiscientos','setecientos','ochocientos','novecientos'];
function trescientosEnLetras(n){
  if(n===0) return '';
  if(n===100) return 'cien';
  let s = '';
  const c = Math.floor(n/100), d = Math.floor((n%100)/10), u = n%10;
  if(c) s += CENTENAS[c] + ' ';
  const resto = n%100;
  if(resto <= 20) s += UNIDADES[resto];
  else if(d===2) s += 'veinti' + UNIDADES[u];
  else { s += DECENAS[d]; if(u) s += ' y ' + UNIDADES[u]; }
  return s.trim();
}
function numeroEnLetras(n){
  n = Math.floor(n);
  if(n===0) return 'cero';
  if(n < 0) return 'menos ' + numeroEnLetras(-n);
  const millones = Math.floor(n/1000000);
  const miles = Math.floor((n%1000000)/1000);
  const resto = n%1000;
  let partes = [];
  if(millones) partes.push(millones===1 ? 'un millón' : trescientosEnLetras(millones)+' millones');
  if(miles) partes.push(miles===1 ? 'mil' : trescientosEnLetras(miles)+' mil');
  if(resto) partes.push(trescientosEnLetras(resto));
  return partes.join(' ').trim();
}
function pesosEnLetras(monto){
  if(monto===null || monto===undefined || isNaN(monto)) return '____________';
  const entero = Math.floor(monto);
  const centavos = Math.round((monto-entero)*100);
  const letras = numeroEnLetras(entero);
  return `${letras[0].toUpperCase()}${letras.slice(1)} pesos ${String(centavos).padStart(2,'0')}/100 M.N.`;
}

function xmlEscape(s){
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;');
}

// Igual que xmlEscape, pero además convierte los saltos de línea del valor
// en <w:br/> reales de Word -- así un tag puede traer varios párrafos (p.ej.
// una lista de prestaciones armada dinámicamente) y se ven como líneas
// separadas en vez de perderse dentro de un solo <w:t>. Mantiene el mismo
// <w:r> (misma fuente/negritas del lugar donde se puso el tag).
function xmlEscapeMultiline(s){
  return xmlEscape(s).split('\n').join('</w:t></w:r><w:r><w:br/><w:t xml:space="preserve"></w:t></w:r><w:r><w:t xml:space="preserve">');
}

// Siempre se resta 1 hora de comida al calcular la jornada, se hayan
// capturado horarios específicos de comida o no (así lo pidió el
// despacho) -- comida_inicio/comida_fin solo deciden si el TEXTO generado
// menciona un horario específico o queda genérico.
const COMIDA_HORAS_FIJA = 1;

function horaAMinutos(hhmm){
  const m = /^(\d{1,2}):(\d{2})/.exec(String(hhmm||''));
  if(!m) return null;
  return parseInt(m[1],10)*60 + parseInt(m[2],10);
}
function minutosAHora(mins){
  mins = ((mins % (24*60)) + 24*60) % (24*60);
  return String(Math.floor(mins/60)).padStart(2,'0') + ':' + String(mins%60).padStart(2,'0');
}
function fmtHoras(n){
  return (Math.round(n*100)/100).toString();
}

// Calcula, a partir de hora_entrada/hora_salida (la de salida REAL, con
// tiempo extra incluido) y el tipo de jornada, las horas extra diarias y
// semanales y la hora de salida "normal" (sin extras) -- esta última es la
// que, junto con hora_entrada, describe la jornada pactada en el hecho 3
// de la demanda (ver mergeTags()). Devuelve null si falta algún dato.
function calcularJornada(k){
  const minsEntrada = horaAMinutos(k.hora_entrada);
  let minsSalida = horaAMinutos(k.hora_salida);
  if(minsEntrada===null || minsSalida===null) return null;
  if(minsSalida <= minsEntrada) minsSalida += 24*60; // jornada que cruza la medianoche
  const tipo = (k.tipo_jornada || 'Diurna').toLowerCase();
  const jornadaMax = JORNADA_MAXIMA[tipo]!=null ? JORNADA_MAXIMA[tipo] : JORNADA_MAXIMA.diurna;
  const horasPresencia = (minsSalida - minsEntrada) / 60;
  const horasTrabajadas = horasPresencia - COMIDA_HORAS_FIJA;
  const horasExtraDiarias = Math.max(0, Math.round((horasTrabajadas - jornadaMax) * 100) / 100);
  const minsSalidaNormal = minsEntrada + Math.round((jornadaMax + COMIDA_HORAS_FIJA) * 60);
  const dias = parseInt(k.dias_laborados_num, 10) || 6;
  return {
    tipo, jornadaMax,
    horaSalidaNormal: minutosAHora(minsSalidaNormal),
    horaInicioExtra: minutosAHora(minsSalidaNormal + 1),
    horasExtraDiarias,
    horasExtraSemanales: Math.round(horasExtraDiarias * dias * 100) / 100,
  };
}

function mergeTags(k){
  const junta = k.tribunal || k.instancia || '';
  const ciudad = /tlalnepantla/i.test(junta) ? 'Tlalnepantla de Baz, Estado de México' :
                 /ciudad de méxico|cdmx/i.test(junta) ? 'Ciudad de México' :
                 /naucalpan/i.test(junta) ? 'Naucalpan de Juárez, Estado de México' : 'Estado de México';
  const jornada = calcularJornada(k);
  // Texto de la comida: específico si se capturaron horarios, genérico si no
  // (así lo pidió el despacho) -- de cualquier forma siempre se resta 1
  // hora al calcular (ver COMIDA_HORAS_FIJA).
  const textoComida = (k.comida_inicio && k.comida_fin)
    ? `de ${k.comida_inicio.slice(0,5)} a ${k.comida_fin.slice(0,5)} horas fuera del centro de trabajo`
    : `fuera del centro de trabajo`;
  const diasTexto = k.dias_laborados || '________________';
  const tags = {
    actor: k.actor || '________________',
    demandado: k.demandado || '________________',
    giro_empresa: k.giro_empresa || '________________',
    dom_demandado: k.dom_demandado || '________________',
    dom_testigos: k.dom_testigos || '________________',
    puesto: k.puesto || '________________',
    puesto_despidio: k.puesto_despidio || '________________',
    fecha_ingreso_letra: fechaLetras(k.fecha_ingreso),
    fecha_baja_letra: fechaLetras(k.fecha_baja),
    salario_mensual_num: k.salario_mensual!=null ? Number(k.salario_mensual).toFixed(2) : '____________',
    salario_diario_num: k.salario_diario!=null ? Number(k.salario_diario).toFixed(2) : '________',
    salario_mensual_letra: k.salario_mensual!=null ? pesosEnLetras(k.salario_mensual) : '____________',
    curp: (k.curp || '________________').toLowerCase(),
    instancia: k.instancia || k.tribunal || '________________',
    quien_despidio: k.quien_despidio || 'una persona que dijo representar a la empresa demandada',
    hora_despido: k.hora_despido || '____',
    testigos: k.testigos || '________________',
    fecha_hoy_letra: fechaLetras(dateToISO(new Date())),
    ciudad_firma: ciudad,
    // Jornada y horas extra -- ver calcularJornada() arriba. Si falta
    // hora_entrada/hora_salida, se dejan los placeholders de siempre para
    // que la demanda siga siendo editable a mano como antes.
    hora_entrada: k.hora_entrada ? k.hora_entrada.slice(0,5) : '____',
    hora_salida: k.hora_salida ? k.hora_salida.slice(0,5) : '____',
    hora_salida_normal: jornada ? jornada.horaSalidaNormal : (k.hora_salida ? k.hora_salida.slice(0,5) : '____'),
    hora_inicio_extra: jornada ? jornada.horaInicioExtra : '____',
    tipo_jornada_texto: (k.tipo_jornada || 'diurna').toLowerCase(),
    dias_laborados: diasTexto,
    texto_comida: textoComida,
    horas_extra_diarias: jornada ? fmtHoras(jornada.horasExtraDiarias) : '____',
    horas_extra_semanales: jornada ? fmtHoras(jornada.horasExtraSemanales) : '____',
    // Rescisión Art. 51 -- ver "Otras plantillas de escritos". Las
    // prestaciones opcionales (letras b en adelante) NO se arman aquí: se
    // construyen en el momento de generar el escrito, a partir de la
    // selección de casillas del abogado (ver generarEscritoConOpciones()),
    // para poder incluir/excluir cada una y renumerar las letras.
    rescision_fraccion: k.rescision_fraccion || '____',
    rescision_motivo_breve: (FRACCION_51[k.rescision_fraccion] && FRACCION_51[k.rescision_fraccion].textoBreve) || '________________',
    fecha_rescision_letra: fechaLetras(k.fecha_rescision),
    fecha_desde_incumplimiento_letra: fechaLetras(k.fecha_desde_incumplimiento),
    persona_responsable_incumplimiento: k.persona_responsable_incumplimiento || 'una persona que actuaba a nombre de la demandada',
    // 11 nov 2026, pedido explícito del usuario: el hecho 4 completo lo
    // redacta el abogado a mano (antes se armaba solo a partir de la
    // fracción elegida, ver construirHechoCausaAuto() más abajo -- ya
    // quitada). hecho_causa_auto se deja vacío a propósito -- si la
    // plantilla .docx de Rescisión Art. 51 todavía tiene ambos tags uno
    // detrás del otro, esto evita que aparezca "undefined" o el párrafo
    // viejo duplicado.
    hecho_causa_auto: '',
    hecho_causa_narrativa: k.hecho_causa_narrativa || '________________',
    // Prima de antigüedad (estilo jubilación / apartado B).
    monto_prima_antiguedad_num: k.monto_prima_antiguedad!=null ? Number(k.monto_prima_antiguedad).toFixed(2) : '____________',
    monto_prima_antiguedad_letra: k.monto_prima_antiguedad!=null ? pesosEnLetras(k.monto_prima_antiguedad) : '____________',
    fecha_solicitud_interna_letra: fechaLetras(k.fecha_solicitud_interna),
    hora_solicitud_interna: k.hora_solicitud_interna ? k.hora_solicitud_interna.slice(0,5) : '____',
    folio_solicitud_interna: k.folio_solicitud_interna || '____',
    funcionario_rh_nombre: k.funcionario_rh_nombre || '________________',
    funcionario_rh_puesto: k.funcionario_rh_puesto || '________________',
    numero_oficio_respuesta: k.numero_oficio_respuesta || '____',
    fecha_oficio_respuesta_letra: fechaLetras(k.fecha_oficio_respuesta),
    director_firma_nombre: k.director_firma_nombre || '________________',
    coordinador_archivo_nombre: k.coordinador_archivo_nombre || '________________',
    gerente_gestion_nombre: k.gerente_gestion_nombre || '________________',
    folio_fiscal_cfdi: k.folio_fiscal_cfdi || '____',
    periodo_recibo_desde_letra: fechaLetras(k.periodo_recibo_desde),
    periodo_recibo_hasta_letra: fechaLetras(k.periodo_recibo_hasta),
    periodo_recibo_desde_iso: k.periodo_recibo_desde || '____',
    periodo_recibo_hasta_iso: k.periodo_recibo_hasta || '____',
    salario_quincenal_num: k.salario_quincenal_num!=null ? Number(k.salario_quincenal_num).toFixed(2) : '________',
    rfc_emisor_demandado: (k.rfc_emisor_demandado || '____').toUpperCase(),
    fecha_hoja_servicios_letra: fechaLetras(k.fecha_hoja_servicios),
    numero_documento_fump: k.numero_documento_fump || '____',
    fecha_documento_fump_letra: fechaLetras(k.fecha_documento_fump),
  };
  const periodos = calcularPeriodosVacacionesRescision(k);
  tags.periodo_vacaciones_anterior = periodos.anterior;
  tags.periodo_vacaciones_actual = periodos.actual;
  tags.pruebas_adicionales = construirPruebasAdicionalesTexto(k, tags);
  return tags;
}

// Periodo de vacaciones (anterior y actual, "YYYY-YYYY") a partir del
// aniversario de ingreso más cercano a la fecha de rescisión -- mismo
// criterio que usa computeLiquidacion() para el resto del sistema, sin que
// el abogado tenga que escribirlo a mano.
function calcularPeriodosVacacionesRescision(k){
  const ing = parseDate(k.fecha_ingreso);
  const fin = parseDate(k.fecha_rescision) || parseDate(k.fecha_baja);
  if(!ing || !fin || fin < ing) return {anterior: '________', actual: '________'};
  const anniv = lastAnniversaryLFT(ing, fin);
  const y = anniv.getFullYear();
  return {anterior: `${y-1}-${y}`, actual: `${y}-${y+1}`};
}

// Bloque único (con saltos de línea) que junta TODAS las pruebas desde el
// punto 5 en adelante -- así no importa cuántos bancos se capturaron (0 a
// 3), la Inspección Judicial y la Testimonial que siguen quedan siempre
// numeradas correctamente. Los puntos 1 a 4 (instrumental, presuncional,
// confesional de la empresa e informe del IMSS) van fijos en la plantilla
// de Rescisión Art. 51.
// Recibe `tags` ya calculado por mergeTags() (nunca llama a mergeTags() él
// mismo, para no crear un ciclo infinito: mergeTags() es quien invoca esta
// función al armar el tag {{pruebas_adicionales}}).
function construirPruebasAdicionalesTexto(k, tags){
  const bloques = [];
  // La prueba de informe bancario (bancos 1-3 + oficio a la institución)
  // se quitó a propósito (11 nov 2026, pedido explícito del usuario) --
  // los campos banco1/2/3 ya no existen en "Editar datos". La numeración
  // de las pruebas de aquí en adelante arranca directo en 5.
  let n = 5;
  bloques.push(`${n}.- LA INSPECCIÓN JUDICIAL, que se realice por conducto del C. Actuario en el local de este H. Tribunal en los siguientes documentos que se encuentran en la empresa demandada ${tags.demandado} en el domicilio ubicado en calle ${tags.dom_demandado}: 1) Contrato individual y/o colectivo de trabajo; 2) Listas de raya; 3) Recibos de pago de salarios, de vacaciones, de prima vacacional y de aguinaldo; 4) Tarjetas o controles de asistencia. Documentos que el demandado tiene obligación de conservar y exhibir en juicio de conformidad con lo establecido en los artículos 784 y 804 de la Ley Federal del Trabajo y que se ofrecen para acreditar los siguientes extremos:\n\na) Que la parte actora ingresó a prestar sus servicios para la demandada, a partir del ${tags.fecha_ingreso_letra}.\nb) Que la demandada pagó a la parte actora por la prestación de sus servicios la cantidad de $${tags.salario_mensual_num} pesos mensuales.\nc) Que la parte actora laboró al servicio de la empresa demandada en un horario comprendido de las ${tags.hora_entrada} horas a las ${tags.hora_salida} horas ${tags.dias_laborados}.\nd) Que la demandada dejó de cumplir con sus obligaciones laborales a partir del ${tags.fecha_desde_incumplimiento_letra}, tal como se precisa en el capítulo de hechos.\n\nPara el desahogo de esta prueba de INSPECCIÓN deberá apercibirse a la demandada que para el caso de no exhibir la totalidad de la documentación base para tal efecto se tendrán por presuntivamente ciertos los extremos a acreditar con fundamento en lo dispuesto por los artículos 805, 827 y 828 de la Ley Federal del Trabajo en relación con el artículo 804 y demás relativos y aplicables de la ley citada.\n\nEsta prueba se relaciona con la litis planteada, así como con todos y cada uno de los hechos y manifestaciones contenidos en el escrito de demanda, y se ofrece a efecto de acreditar los extremos de la acción intentada.`);
  n++;
  bloques.push(`${n}.- LA TESTIMONIAL a cargo de los CC. ${tags.testigos}, quienes tienen sus domicilios en ${tags.dom_testigos} respectivamente y a quienes me comprometo a presentar el día y hora que esta H. Autoridad determine la audiencia para su celebración, testigos que declararan sobre los hechos del escrito inicial de demanda como de sus aclaraciones y modificaciones a la misma.\n\nEsta prueba se relaciona con la litis planteada, así como con todos y cada uno de los hechos y manifestaciones contenidos en el escrito de demanda, y se ofrece a efecto de acreditar los extremos de la acción intentada.\n\nTestigos que declararan sobre los hechos ocurridos el día ${tags.fecha_rescision_letra}.`);
  return bloques.join('\n\n');
}

// ---------------------------------------------------------------
// Generación real de la demanda en formato Word (.docx), a partir de la
// plantilla original del despacho con los MERGEFIELD convertidos a
// {{tags}}. Se procesa 100% en el navegador con JSZip: se descomprime el
// .docx (que es un .zip), se sustituyen los {{tags}} dentro de
// word/document.xml y se vuelve a comprimir — sin depender de ningún
// servidor y sin alterar el resto del formato original.
// ---------------------------------------------------------------
let JSZIP_LOADED = false;
function ensureJSZip(cb){
  if(window.JSZip){ JSZIP_LOADED = true; cb(); return; }
  const s = document.createElement('script');
  s.src = 'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js';
  s.onload = ()=>{ JSZIP_LOADED = true; cb(); };
  s.onerror = ()=> alert('No se pudo cargar la librería para generar el Word (JSZip). Verifica tu conexión a internet.');
  document.head.appendChild(s);
}

function base64ToUint8Array(b64){
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for(let i=0;i<bin.length;i++) arr[i] = bin.charCodeAt(i);
  return arr;
}
function uint8ArrayToBase64(arr){
  let bin = '';
  const chunk = 0x8000;
  for(let i=0;i<arr.length;i+=chunk) bin += String.fromCharCode.apply(null, arr.subarray(i, i+chunk));
  return btoa(bin);
}

const PLANTILLA_DOCX_DEFAULT_B64 = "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";
const LOGO_DESPACHO_B64 = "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SgMZ6GDHhJTCB3xE8/N79OvfP+MLsfSzDz8EcRzogdXl+NKTgGQAMwh0IpCzHH0/yEsVYABLGIh7NZU7ly766KO2bdu1O/zI444Di0ZBTNMBFwBB2smmd9FabUlusqkSCeEOBbnMgCAx/3+RRgyRsmzy5waTCiwxBJaxD/iuhPRdxzEty7J1Tatds3p1EISSklAQ35c+hBBNdfp67oTNadLuaTMcx3EIIcR1XTcej8dffPHFF48//vjjFy1atGjUqFGjVqxYsUKlUzmO46jgVSwWi/3X+/4zAuecu67rVldXV3fq1KmTajgYrkz7MUNKKTOZTOaXv/zlL4cOHTp0/fr165999tlnw5+r50psRbX6cV3XJYQQxhhzHMepra2tBZqlHff2toc1fmOxWEz10QL2btrX3vapklz+PqSEhGYY7br36tWle48e73+wcKGs2bkT1KPwMhlACE8w+IDPAU4FKJE5UhM5y1JCmhymzqATCXww/5136murq/fdf/Dg/P6DByNSXAweicCOUB8I7p4SstlLKgSk6gEgBIhqutfcmJBCkP9UkOTroPRjJYRUhJrbAkGZpoHqmhtIFdLikpKS6qqdO4O225zD833pC58Eml9EQMqM47pl5e3b79JWWzYTa5OObe5OXVBQUKDruv7ss88+27dv3747duzYceKJJ564ePHixerkVhZXJpPJMMZY2F/Wit2DUkqz2Ww2Ly8v729/+9vfnn322WeVpfpTGf4rq/OSSy65JJVKpZ588sknVbK/Km9WJEkppS2H+yJnCAABkZ155plnduvWrdt3MRpS2w4ADQ0NDWr4f9ttt93217/+9a97a717mVQpzTllghIiOy+vpEPXrkWF+fmL3p8/H9L34QkPXiYbRPoZA+GckVzdPgNv8m1mslkiAc+D15BEA+fgVRvXrv3i88WLHR8Y8YvjjkN5t25gtp3KZrPEJDkVfkgSTGASlMgcv6m2JMT3g8nLdV2BoN/mccmJu6qUASBHehJS+pBCBHlb0AwDpq736dOnT9WO7duRTaUCbhdC41SLRIwIpJTV1dXVmWw2e8DgQYMABD7inMXdMiAmhBCcc15VVVV1++233z5q1KhRhmEYBxxwwAFr165dSwghdXV1dWrY73mepzqktgaqvh7KCiopKSn53e9+97uPP/7443Q6nTYMw/gpVJSpofOYMWPGjBgxYkRjY2PjrbfeeivQ3GJcDf9b9iMzcgACN0kkEomMGTNmzP3333//wIEDB34XLcR93/c1TdMUgVNKabt27dqdd9555ykhoL2BvUqqVNM0KQCNMw3gLFLWocOQ4SNHbtu4bh02r1/fNKMUEtl0Nuh5p2mehEcA4nrUJdA04noek65gAPMB30NQnoR0Mvnph+++m04nk8XtOnc+9Fe//jX0aBTReNz1pa92kEmwuMHjHOA2oTaHhyAn3w06YxPRpGwld0NO/zVCLoeWKVxECazwnNqULwQYY3Y0Etm+edMmSCmDCL+URAiSTQVR+8aqqqpt27ZtKy0tLc0Fq5q8qbpOdQDQuKYRBP5Tz/O8k0466aTzzz///HQ6nT777LPP3rhx40ageeimck6VDw1oDVTtDmFJRKC5Fcz//d///Z/ned5DDz30UEs/5A8Z4SF4eHvD2QuapmlXX3311QBwxx133KHEp8PdfHeHbDabDQesMplM5o9//OMfly1btmzq1KlTv6tc3rDlTCmlEydOnEgppaoSbG9gr+6YyJWtEc1koJrWve+gQXo0L2/tssWL4SSTTXXrTf7HoOVI8BakhMYAznV4TAO0nMUrPcADKDHikci2zxct+uT9BQsiUcvq1KtPnx6nnHkmBABGGY0YEaEsRQ9CB9G5JFwHdAZBm0tRc7REg+ORa+X67TnSczmpKhc2l08aeBn8YNgPKWXbbt27p51stnLrtm1wPQ9SCMjmNjRBgULQCdaOxuPRNuXl3LZthPQuCUB8z/WBoK4fAC677LLLOOf8hRdeeGH69OnTw8TQiq+GauViWZal2l+rm5Dv+75pmuYFF1xwwYYNGzZ8+OGHH6pk8x9DoEoRG+ecq+1V+bZAMPwfPHjw4IMOOuignTt37rz33nvvtW3b/qbR+0wmk1HrGD9+/PiuXbt2feqpp55qamK5l6G6+qryWdu27ZNOOumk7du3b585c+bMvbXevVz7H7SHzhJKES8sHDB0+HBPSLnkkw8+gO84AWlQySQok8i1pg7ySIPhMucUlCpVp+AzKkECRb5sbU0N3Ezmg7lvvLF6yeLFhAIHjxo9uve4CRNQ2LZIZKkHqnGi2UbaR9oFcT34ngamNQWiwlFz0pQn8K384E3WqFp20/vK2cwYZODyAOd80IFDh27dunUrGurrm7um5pr6Kf8yIcTxXNeK2LYVsW3PEz78oPNq+EQlkGCMsWOOOeaYwYMHD25sbGy8884771Tz/Bgu+u8buq7rKtihch6tHJS83XXXXXcdY4z9+c9//jMhhKhk8x+Dpaqq6RSJqpuB4zhOJBKJSCnlww8//DDnnN9www03EEJIKpVKqU6532Qdyt86adKkSY2NjY1PPPHEE99VYYmUUqpArWEYxrBhw4Z169at2xNPPPHE3jz/914EjggJRiWkEMIjpKxPnz7tOnbpsuij999PbdiwASQXNArKK6kEpGpk1xRkAliOVILWxIAIBE5y7j7KGNxMRq764os1n7z7bofOnToRjdIjjj7uuLYlhYVzZs6c6W/essXLBopOBEGTQApJESyU+uFa+eYW198CFKGqYJjSJICkuV6IuhmJpLLZLBjnRnmbNh07d+ny6qxZs8AZg+t58D2PACAiRPy+lHW19fWSUOoKKeE6DgilEEGQgAReVupJ6Unfl8cff/zxAFBRUVHx4YcffqguHM4535tVJT8FKItUNSgsLCws7NatW7fS0tJSzjkvKSkpueiiiy4CgD59+vS58sorr2xsbGz0PM/bsWPHjueff/7573cPvh6qb1h4OE4ppclkMjl+/PjxPXr06FFRUVHx2GOPPaZcQpqmaeEy5a9b9uGHH374wQcffPBdd911V2VlZeV35a83DMNQ7qxsNpu9/PLLL0+n0+lHHnnkkb253r2a1kCoR6XQJMx4vO/QQw8lYGzJp4sWQeR62gs/CNXkxEcgAzNdghIPEIDnCQjhoXlYHizYF5BAxI7Hk/WpFEgms/Stl14qLyss3Hfo0KHUjMX2HTpqVGHbbt1ef+6552oXffop/GRSs3TdaayuBhy3qZKqZZRfQjanKH0bBiulOYu9Ka1LDedd1/fV0P+AIQcdtL1q505n27ZtkCrhX0oGSSUgiSJl13W37wz0TTVN00AZo4Zti2RDg8wRNiFBxgUAFBUVFWWz2WwymUyGhU5UoOFb2MGfLGKxWKyhoaHBcRwnLy8v78ILL7xwxIgRI0zTNLds2bJl6NChQw3DMD799NNPY7FYzPM8r23btm2rqqqqfgyN71TxAmOM+b7vZzKZjG3btq7rem1tbe0111xzje/7/t/+9re/OY7jqECmStH7uuUrEr7ssssuy2QymX/+85//BALS/i589tlsNqvap3fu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UVFRy+NTUFBQoJ6r49myLXq4qEWtZ8GCBQtqampqRo8ePVod492NYsrKysrU8/z8/PzdPW+5/v8YYZ9q8A7nuVF2E6EGbadh2IBtAEaQpE8ZoGlgloVIQUGbo8eOvfCe++9HeXk5LNOCRjXoRCcU1KAwbAY7QhCxCKyAXCljahhNQb9EqE2kGgz/lQsgaAGtaRo0TYOuc+i6xm2bm/n5oNEoeGEh2vfvP/p3t9zy++lvvYV9hg8HLy0F4nENum6BWIrYaWgdX/m3qw+VkF0eKSUkIGkOcEJAtEgkAm4YMAoK9J6DB//mlvvvP/Omu+5Cfnk5rLw80ODYUqLrBJpGCGMEICaDGbg2KAWPRBDt0OHk6+6779Qb7r8fVnk52O5JNdiyXaunwsOkfv369bvwwgsvfOGFF15YvXr16rq6urpsNputra2traioqPjkk08++fe///3vRx999NG//OUvf7n88ssvv/baa6/95z//+c9p06ZNW79+/frq6upqGUJjY2NjVVVV1Y4dO3bMmjVr1qRJkyZ169atm1p/2KWg3A8tW1zE4/F427Zt2wLNF4dt2/Z+++2339SpU6fubpjfcri9u6G4Wr8idEopbXlhM8ZYly5duqhhrPpcz2HcuHHjamtra5988sknCSFEEaiav2W+p3quhoznnHPOOZ9//vnnGzdu3Dht2rRp++yzzz5qXrVt4f3am1DHQR2fd9555x0hhLj99ttvB3ZtPRLenrCrQsEwDEPdDLp06dJFSik3bNiw4d///ve/ldV4zTXXXKP2TblAlPUH7EpW+fn5+bqu62FXCbD731fdDFsOy3v37t1727Zt29atW7eu5fFUhByNRqNqPwkhJNx+5d577733448//viLL774QqWDha+f/x7NnlIKwnmYUG3AtgDLBMyAVDkHLIuwvDzYRUXQI5FBx48bd8FNf/oTookEtEgEWjQKGomARCKExGIElqXDMExwMwIayQfPTwCJCBAJlqemkNsh51PlBFxNGoGmEWgGgWEQGJyAg1BKqK7bgM0BDjsWs/sPHXrBv155Zfzt06ahbOhQ0HbtAMtSNwUOcJPBDG4mOd/pbuL2zYcn2JYWwqw5P3Dz8QIBgRWJQMvLQ0H37sf87vbbf//4q692OmzsWHDLAmdc49CC72katEgkON5AE6mSHKla7dqdePWdd55+0/33w27bFjwSAW8m1WDLKA2fZC0vgt35D+PxeHz//fff/7TTTjvtqquuuuruu++++9FHH3100aJFi8LEqYZaH3/88ccvv/zyy/fee++911577bXnn3/++ardhjpJ1XpVK2u1TcqyUP5ctQ2maZpXX3311alUKpVIJBJqOw866KCDXNd1b7rpppuAYPhYVFRU1L59+/b777///mp9ympijLGWQsRqPZZlWUccccQR48aNGzds2LBhYV9bQUFBwYcffvjhrFmzZh144IEHXn/99ddPmTJlyr333nsvACxcuHChlFIOGzZsGLAr+SUSiYSq3lHvde3atWtxcXExAAwcOHBgJpPJPP30008PHz58+KeffvrpuHHjxhUWFha2tMy+q+G/UsUfP378eCmlXLVq1Sp1Q1Ofq+eMMVZWVlY2adKkSWvXrl0rhBCff/7558CuFuisWbNmqUq0e+65557u3bt3r62trf3ss88+C+8bpYG+qaZpWkuf88qVK1e+/PLLL48YMWLElVdeeeWrr7766j333HNP+De94YYbbli+fPnyxsbGxvnz589XN+nS0tJSxhi7++67785ms9m///3vf1ff2Z3lOX78+PHHH3/88SNHjhypztdLLrnkkmw2m500adKkiRMnTtyxY8eOLl26dAGaf+f//GirgFGQNxoMiXO+RAYwHdAVoZqAaUGzTD0/n/DCQqCwELSwEFo02mfkmDFHnHb22Yi3aQOjuBiJjh2hl5fD7tgRvLwcetu2RG/ThtGCAgbLMsANG9SOgkd5M2fuQqpq+wgNGj8RCkoYWHgKrNuA1AqAgnwg3zKZhfzi4sKjTz/9utdWrWp35MUXo2jwYCAeD7E3tylsDsp3DUy1SIbaA5m2JFWqW5ZS34IWjaKgS5fOx5533k0vfPTR2KvvvBPRtm0VIeqAbhvUBjEMUMsKRgWBj1XdJAJpw/LyJlK12rYFi0TAKGtJqmpbY7FYjDHG1MUeHjLv7q6rTqx27dq1u/jiiy9etmzZMjWMf/XVV189//zzz+/atWtXZelFIpHInqK56qLZ0zqA4GK1LMtS702YMGGClFKeddZZZwHAaaeddprjOM7kyZMnt3Q/bNq0adPChQsXAsApp5xyyssvv/zy2rVr195yyy23qHkUadq2bU+ePHlyfX19fXV1dXVdXV1dMplMDhoUKH7FYrHYTTfddJNyX0gp5ZQpU6Z8+umnnzY2NjYOGDBgQENDQ8PixYsXq+UBgW9UuUyi0Wh08uTJk9evX79+6dKlS1UL77///e9/P+20006TUspx48aNA3YNWBmGYewp6Lc3YRiGYdu2vXnz5s1SSnnhhRdeCAS/SUsLf9iwYcPUDfbJJ5988m9/+9vf1qxZs0bdRCORSKR9+/btN23atCmbzWbPPvvss9V3a2pqahQBDxkyZMjs2bNnf/jhhx9u3759ezabzTY2NjaqhoJ/+9vf/qZKTD3P82bPnj174cKFC4UQQtM07dBDDz109erVq9V23HXXXXdVVFRUtG3btm34XKuoqKiQUsqSkpISYNcga+fOnTs//vjjj1fnUF9fX5/NZrMDBgwYQAghjz/++ONSSllUVFSkltcyGPqfQ1lnFHRXUgWULzQCREzA1IKUUy2InBcWgpWXI9atm9172LChp02adPjEq6/uMOrkkzuM+fWv248588yOR55zTtuRZ5zRccxZZ3U98uyze4457bQuh44dW9p/2DCjvEsX2Hl54JrWNNxv+ccQtFfhmgau68FkmuC2HUzRKLRoNHi0rHwgvwAoMAETpmaisFu3Eb+fPPnkm599tuSAE08ELShQNwsOcJNykymO3Q2phsk0TMZfJlVKwXQ9mKJRxMrLux515pmn3z516m/+8dxzeYOOPBJ6Xh5y/mUDMAwKg3DLClpQ56KZuYh+sLyAVE+++o47zrzxvvsUqZKWpEoCBaXwT6pet7RaLcuy1AWuaZp23HHHHTdlypQpytpYunTp0iuuuOIK5RdT39+ds1611wC+bG2FfW/AnqOo++67777bt2/f/sYbb7xx4YUXXiillKrkM+wuOO20007LZDKZioqKis8///zzVCqVuvLKK69866233kqn0+nTTjvtNNM0zYEDBw68//7776+oqKioqampueqqq64CgGefffZZKaXs0qVLF9M0zXbt2rXLZDKZbDabXb169eo+ffr0adu2bdvbbrvtttdff/31f/7zn/+UUkqVwwl82S/42WeffSallC+88MILI0aMGME55x9++OGHyWQyOWLEiBFVVVVVDz744IPhY9GmTZs2Rx111FFDhgwZ8l1mABBCSCwWi9144403Sinlm2+++SbQ/LuE3SOnnnrqqUIIsWnTpk2jR48eDQBjxowZc+ihhx4aPg8efPDBB6WU8rLLLrsMCM6H448//ngppXzuueee22efffbZunXr1mQymXzggQceKC8vL+/atWvXysrKyrfffvvtnj179kyn0+mGhoaGZcuWLVO51XfccccdL7744osTJkyY0NjY2FhdXV09cODAgbZt20cfffTRhxxyyCFqG/Lz8/OHDRs2LJPJZGbPnj1bVYmpz0tKSkreeuutt1KpVOr0008/HQBefPHFF13XdYcOHTqUc85/+9vf/lZKKUePHj1aWce6ruv5+fn5F1988cVh3/5/cMRDpEpCw2AE6VYqwKQBGiGEgBgGWF4ea9+v36BfTZp0+i1PPPGbybNmXffy55/f8PKSJZc/vWDBDc998MFlj73++nVT33nnkgdfeunEG+67b9T/3XDDQedcccWYS2+44cQbb7tt9CXXXlt06JFHIlFSAjMSgW4YwWRZwRSJQM+5EfRYDHoiAS0/H1phIbTCQvCiIvCiImhFRdCLi0EjEQMwijmKTcAEBUVp9+7offjht878/PN9j500CVabNqAB4TCAcdocjAuG4M37/nWEGk75YozkxFIiEcQ7dEDnIUNOuOHBB2967sMPux577rkwSksDXypoREfEZrAZwDTdDqzVHKk2CcoQEDDLgt2mzcl/uP32gFTLysAsK0yqhDBG6K7FCy0JjrFdSbdjx44dr7/++uvXrFmzRtWu33LLLbeok1pdIC0JWflsW1qjX0UO6jvhi7HlfO+88847KtD13HPPPafWr+YbNGjQoIaGhoZcQZn373//+9+dO3fuDAQXoLJ0hBBixYoVK95+++231bwvvPDCC/Pnz5+fTCaT55133nnq+CxatGhRNpvNLl26dKmybgkhRFkrK1asWCGllH369Omj0naA5qHve++9954QQkybNm1a+LOtW7dura2trWWMsWXLli3bsWPHDsMwjKFDhw595plnnlm9evXqadOmTVPE8F0WZhxwwAEHSCllQ0NDQ8+ePXvuzqd79NFHH71jx44dNTU1NQMGDBjAGGNPP/3001JKOWvWrFlqmyORSKS2trZ21apVq9R3DcMwXn311VeFEOLiiy++eO7cuXM9z/NUaxYAGDFixAgppXz99ddfv+++++5Lp9Pp9evXrw+7Zdq3b99euYDq6+vre/To0aOwsLDwsccee0xKKV999dVXbdu21Q133rx586SU8tJLL70UaPa76rquv/LKK69IKWUymUw+//zzz3/88ccfV1dXV1900UUXqf1XjQ3fe++99zjn/Fe/+tWvVBzhgQceeGB3boRvhpbR7hCpNgWxlHsgmkjAyMsbd9Utt/z5xYULb5q9cuVVc2trz/93ZeXNH7vuyfe9/vqQ82++GV2GDEGivBylHTtCj0RgRCKI5uWhrFOnfqdMnHjEH267bfwdTz55wp3PPHPq3VOnnvfA88+feOujj/Y/43e/Kxpx4ol5w375S3vAyJHouP/+evchQxDv2BF5HTuisHNn8MJC6EVFiJSVgRcUwCwvD0jHMEACotN00wxIuLR05Hl/+MOkO594AoVdusAoKFBDbsYiESBHrHsgVUWmEZ1GDBZE51UKGpAjFQICpmnQCgrQeciQ39w5Y8afXvj441GT/vIXxNq1gxaNguU0UdHsUlBLAAkuXJ3ksiMYZeC2Dau0NK//iBHn/vmBB6AXFipStQ0a+I5zvxdjzRc+0OycV340ILA2nn322Wez2WxWSinnzZs37+STTz75m7SbUD7RloTaMusA2DW1SS3bMAyjZ8+ePS+44IILpk6dOvXFF1988fnnn3/+zDPPPPP++++/P5PJZKqrq6vVNiuivuWWW26pqampUaT7yCOPPGKapmnbtv3AAw88oMj0rrvuuqt79+7dgSDhfM2aNWtOPfXUUy+99NJLL7rooouUj4wxxtSFX1VVVdWtW7dujAWdEDgPGiV27Nixo5RSrl8f6AArlSq1Tw8++OCDjuM42Ww2q8iAc87VUFb5gpVVWFdXV7d9+/btd9xxxx1q+Kzl8G2SangfgOY8UrXtn3766adh8mmZr8kYYx999NFHUkp5yimnnFJaWlr69ttvv63862F/5euvv/66lFLOmDFjhgqCnXjiiSdKKeWmTZs2DRkyZIiUUi5btmyZ+k4sFostWrRokeu67umnn356MplM1tfX13fu3LlzeGRlWZb10UcffeR5nnfqqaeeWlBQULBgwYIFUgZtW2655ZZbFLH/7ne/+52UgcB2eXl5eVioWm3P2rVr15577rnnXnbZZZedddZZZymRnFgsFrv//vvv3759+/Y5c+bM8X3fr6urq1u9evXqiy+++GK1PS2Ni/8C4bShXZPwNYMHOZe6YSBeXHzOHQ8+eMfczz77wxsrVly+IJ2+dKGUZ01fvRp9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x9955+x/LVgw/ubp0/sdd/nl8S7DhiGvY0fYBQW9x44bd97f77kHBe3bgxYWMqtNG6onEs2EGuxvS19q03NGOOUs8L3SXH4uj0ahxWIoKC8//PQLL/zTlDfeuOyhF1809z38cETbtUMk8KM2HVvCeRCY+jKpIkeqHOCUgoJpGoyiosS+Bx98xrW33QYtLw+6aXJOmyxnTTMM3Y7F1M0gPz8//7zzzjtv5cqVKxsaGhpWr169+sYbb7wxTBrKov1vIs/hXMOW7x9xxBFHfPDBBx9IKeW2bdu2TZ48efJZZ5111uTJkyfX1tbWbty4ceOll156aZiYlWUKBJbt6NGjRx911FFHxXK4995771XDu9ra2lolnLxkyZIlEyZMmKByUIHm4W40Go1OnDhx4lNPPfXU66+//vq0adOm3XTTTTcVFhYW9u/fv//vfve736mLZndFD4QQcuutt95aUVFRkU6n077v+++99957v/3tb3+r5rVt2x4wYMCAyy677LLzzz///MGDBw8uLy8v/+yzzz6rr6+vV9kMl1xyySVSSnnffffdFz5e6tibpml+WxkA4ZtjOB1JjRKuv/7664HmAojwUFndEE877bTTLr300kvHjx8/vuX29ujRo4c6jwYMGDDANE1z4sSJE19++eWX77zzzjsPOOCAA4DmDA9N07TRo0ePnjRp0qRTTjnllE6dOnWKxWKxbt26dbv88ssv31P2g2ma5pgxY8acf/7554fPDyBIcerZs2fPsIvpwAMPPPCzzz77bMmSJUueeuqpp8aMGTNG5RSbpmleeOGFF06fPn361KlTp06ZMmXK73//+9+fccYZZyif8KGHHnooAMyYMWOGEEL86le/+lX4WP7XgcRdSTWc/K8KAAJ/mmboRlAppGmwYjGY8TjKOnTocNTYsVc/PX36Kxu3b39i0fLlUz5bu/aVtTt2PDJ30aKTrvrznwv2PfBA5LdrBxaNwgjyMplGtWjEiBoWt1jUikJjGjjlTROjDIxzmLYNynkwaRrRLSuw2DQN1DCg5+ejoFevfX/zxz+e/fTHH1/08oYNl8/avv2aWZs3n3nbzJl9f3XxxegyYADf94ADJt52772FA4YOhZZIgEQiGrcs0uImsqdcVF3XdUWoNFFcDC0eB4/HUdi586ATJ07805Q33ph095NPtht27LHQCwpgJhKgoJbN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";
let PLANTILLA_DOCX_B64 = null; // se carga desde storage o desde el valor por defecto embebido
async function loadPlantillaDocx(){
  try{
    const r = await api('GET', 'plantilla.php');
    PLANTILLA_DOCX_B64 = (r && r.custom && r.base64) ? r.base64 : PLANTILLA_DOCX_DEFAULT_B64;
  }catch(e){ PLANTILLA_DOCX_B64 = PLANTILLA_DOCX_DEFAULT_B64; }
}
async function savePlantillaDocx(b64){
  PLANTILLA_DOCX_B64 = b64;
  try{ await api('POST', 'plantilla.php', {action:'upload', base64:b64}); }catch(e){ alert('No se pudo guardar la plantilla: '+e.message); }
}
async function resetPlantillaDocx(){
  PLANTILLA_DOCX_B64 = PLANTILLA_DOCX_DEFAULT_B64;
  try{ await api('POST', 'plantilla.php', {action:'reset'}); }catch(e){}
}

// Genera y descarga un .docx a partir de cualquier plantilla (en base64) con
// los mismos {{tags}} que usa la demanda — motor compartido por
// generarDemandaDocx() y por la biblioteca de plantillas de escritos.
function generarDocxDesdePlantilla(k, plantillaB64, nombreBase, onDone, onError, extraTags){
  ensureJSZip(async ()=>{
    try{
      const tags = Object.assign({}, mergeTags(k), extraTags||{});
      const bytes = base64ToUint8Array(plantillaB64);
      const zip = await JSZip.loadAsync(bytes);
      let xml = await zip.file('word/document.xml').async('string');
      Object.keys(tags).forEach(key=>{
        xml = xml.split('{{'+key+'}}').join(xmlEscapeMultiline(tags[key]));
      });
      zip.file('word/document.xml', xml);
      const out = await zip.generateAsync({type:'blob', mimeType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'});
      const nombre = nombreBase + ' - ' + (k.actor||'expediente').replace(/[\\/:*?"<>|]/g,'') + '.docx';
      const url = URL.createObjectURL(out);
      const a = document.createElement('a');
      a.href = url; a.download = nombre;
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      setTimeout(()=> URL.revokeObjectURL(url), 5000);
      if(onDone) onDone();
    }catch(e){
      console.error(e);
      if(onError) onError(e);
      else alert('No se pudo generar el documento: ' + e.message);
    }
  });
}

function generarDemandaDocx(k, onDone, onError){
  generarDocxDesdePlantilla(k, PLANTILLA_DOCX_B64, 'Demanda', onDone, onError);
}

// Vista previa de texto plano (rápida, sin depender de JSZip) para mostrar
// en pantalla antes de descargar el .docx real.
function generarDemandaTextoPreview(k){
  ensureJSZip; // no requerido aquí; solo se usa el mismo mergeTags
  const tags = mergeTags(k);
  // Extrae un resumen legible a partir del propio documento no es trivial sin abrir el zip;
  // se construye una vista previa basada en los campos capturados.
  return Object.keys(tags).map(key=>`{{${key}}} → ${tags[key]}`).join('\n');
}

function isCaseClosed(status){
  if(!status) return false;
  const s = status.toLowerCase();
  return s.includes("pagado") || s.includes("ya no quiso");
}

// Un convenio (acuerdo/conciliación con monto pactado) se detecta por la palabra
// "convenio" en la última nota. Esto excluye ofertas rechazadas ("solo ofreció $X")
// que no representan un acuerdo alcanzado.
function tieneConvenio(kase){
  const meta = getMeta(kase.id);
  if(meta.convenio_manual && meta.convenio_manual.activo) return true;
  return /convenio/i.test(kase.ultima_nota || "");
}

// Monto del convenio: prioriza lo capturado manualmente por el abogado sobre
// lo detectado en la nota importada, porque es el dato más confiable.
function montoConvenio(kase){
  const meta = getMeta(kase.id);
  if(meta.convenio_manual && meta.convenio_manual.activo && meta.convenio_manual.monto){
    const n = parseFloat(meta.convenio_manual.monto);
    if(!isNaN(n)) return n;
  }
  return extractMonto(kase.ultima_nota);
}

// Etapa procesal real del asunto — determina si la prescripción sigue
// corriendo o ya quedó superada por otro evento (demanda presentada,
// convenio alcanzado, cierre del asunto).
function caseStage(kase){
  const s = (kase.status||"").toLowerCase();
  const meta = getMeta(kase.id);
  if(s.includes("pagado")) return "pagado";
  if(s.includes("ya no quiso")) return "desistio";
  // Si el abogado marcó el asunto Concluido a mano (checkbox aparte, por
  // cualquier motivo -- se resolvió fuera del sistema, se decidió no
  // seguir, etc.) eso manda sobre cualquier etapa procesal de la bitácora:
  // antes caseStage() no sabía nada de esta marca manual, así que un
  // asunto Concluido podía seguir mostrando "Convenio · cobro pendiente" o
  // "Constancia recibida · falta demandar" como si siguiera activo -- una
  // contradicción real (detectada en producción: casos Concluidos que
  // salían en la búsqueda de "pendientes de presentar demanda").
  if(meta.concluido_manual) return "concluido_manual";
  // La bitácora manual de etapas (registrada por el abogado) tiene prioridad
  // sobre el estatus importado de la hoja de cálculo, por ser más reciente.
  if(meta.etapas.demanda_presentada && meta.etapas.demanda_presentada.fecha) return "juicio";
  // Mismo criterio que arriba: la bitácora es fuente de verdad para "ya
  // llegó la constancia de no conciliación, falta presentar demanda" --
  // antes esto SOLO se detectaba por texto crudo importado (el
  // s.includes(...) de más abajo), así que un asunto cuya constancia se
  // registró en la bitácora (no en el status importado de la hoja de
  // cálculo) se perdía como "activo" genérico, sin avisar que ya toca
  // demandar. Se detectó en producción: un asunto con "Constancia de no
  // conciliación recibida" en la bitácora no aparecía al buscar "asuntos
  // pendientes de presentar demanda".
  if(meta.etapas.constancia_no_conciliacion && meta.etapas.constancia_no_conciliacion.fecha) return "constancia_demanda";
  if(tieneConvenio(kase) || s === "convenio") return "convenio"; // convenio pactado, a la espera de cobro
  // "Tribunal CDMX/Edomex/Federal CDMX/Federal Edomex" (lista estandarizada) y el
  // texto legado "Juicio en Tribunal" indican lo mismo: demanda ya presentada,
  // Art. 521-I, prescripción interrumpida.
  if(s.includes("juicio en tribunal") || /^tribunal /.test(s)) return "juicio";
  if(s.includes("constancia presentar demanda")) return "constancia_demanda"; // ventana crítica: hay que demandar
  return "activo"; // conciliación en trámite u otra etapa previa a demanda
}

// Solo estas etapas mantienen vivo el riesgo de que corra (o siga corriendo) el
// plazo de prescripción.
function isPrescripcionRelevant(kase){
  const st = caseStage(kase);
  return st === "activo" || st === "constancia_demanda";
}

// Un asunto se considera "Concluido" si el abogado lo marcó manualmente como tal,
// o si el estatus importado/derivado ya lo cerró (pagado o cliente desistió).
function estaConcluido(kase){
  const meta = getMeta(kase.id);
  return !!meta.concluido_manual || caseStage(kase) === 'pagado' || caseStage(kase) === 'desistio';
}

// Resultado de un asunto ya concluido, para la tasa de éxito. No se inventa
// nada: si no hay convenio pagado, desistimiento, o un resultado de
// sentencia registrado a mano, el asunto simplemente no cuenta todavía.
function resultadoAsunto(kase){
  const stage = caseStage(kase);
  if(stage === 'pagado') return 'convenio_pagado';
  if(stage === 'desistio') return 'desistio';
  const meta = getMeta(kase.id);
  const sent = meta.etapas.sentencia;
  if(sent && sent.fecha && sent.resultado) return 'sentencia_' + sent.resultado;
  return null;
}

const RESULTADO_LABEL = {
  convenio_pagado: {label:'Convenio pagado', color:'var(--green)', exito:true},
  sentencia_favorable: {label:'Sentencia favorable', color:'var(--green)', exito:true},
  sentencia_parcial: {label:'Sentencia parcialmente favorable', color:'var(--brass)', exito:true},
  sentencia_desfavorable: {label:'Sentencia desfavorable', color:'var(--red)', exito:false},
  desistio: {label:'Cliente desistió', color:'var(--gray)', exito:null},
};

function manualStep(n, titulo, contenidoHtml){
  return `<details class="manual-item"><summary><span class="n">${n}</span> ${escapeHTML(titulo)}</summary><div class="manual-body">${contenidoHtml}</div></details>`;
}

function manualHTML(){
  let n = 0;
  const secciones = [];

  secciones.push(manualStep(++n, 'Cómo entrar al sistema', `
    <p>La primera vez que abres el sistema, ves una lista con los nombres del equipo, cada uno con un candado que dice "sin contraseña aún" o "protegida".</p>
    <ol>
      <li>Busca tu nombre en la lista y dale clic.</li>
      <li><strong>Si dice "sin contraseña aún":</strong> el sistema te va a pedir que escribas una contraseña, y luego que la repitas para confirmarla. A partir de ese momento, tu cuenta queda protegida con esa contraseña.</li>
      <li><strong>Si dice "protegida":</strong> te va a pedir la contraseña que ya creaste. Escríbela y dale continuar.</li>
      <li>Entras directo al Tablero.</li>
    </ol>
    <div class="tip"><strong>¿Se te olvidó tu contraseña?</strong> No hay forma de recuperarla tú mismo — pídele al Administrador que entre a "Equipo" y le dé clic a "Restablecer contraseña" en tu nombre. Después de eso, la próxima vez que entres el sistema te va a pedir crear una nueva.</div>
    <p>Para salir en cualquier momento, ve hasta abajo a la izquierda y dale clic a <span class="tag">Cambiar de usuario</span>.</p>
  `));

  secciones.push(manualStep(++n, 'El Tablero, de arriba hacia abajo', `
    <p>Es la primera pantalla que ves al entrar. Aquí está, en el orden exacto en que aparece:</p>
    <ol>
      <li><strong>Botón "Generar reporte ejecutivo (PDF)"</strong>, arriba a la derecha — genera un reporte imprimible con todos tus números del mes (lo explico a detalle en la sección 12).</li>
      <li><strong>Cuatro tarjetas</strong> con números grandes: cuántos asuntos activos tienes, cuántos con prescripción crítica (10 días o menos para vencer), cuántos próximos a vencer (11 a 30 días), y el total de dinero en convenios.</li>
      <li><strong>"Casos que podrían estar atorados"</strong> (solo aparece si hay alguno) — significa que ya pasó el plazo legal para la siguiente etapa del juicio y nadie la ha marcado todavía. Dale clic a cualquiera para abrir ese expediente directo.</li>
      <li><strong>"Asuntos activos sin movimiento en 30+ días"</strong> (solo aparece si hay alguno) — nadie ha tocado ese expediente en un mes completo, sin importar en qué etapa esté.</li>
      <li><strong>"Prioridad de prescripción"</strong> — hasta 8 asuntos, ordenados del que menos días le quedan al que más. Cada uno trae un círculo de color: rojo significa crítico, ámbar significa próximo, verde significa que hay margen.</li>
      <li><strong>"Convenios con cobro pendiente"</strong> — a quién le deben pagar, cuánto, y la fecha de pago agendada del lado derecho.</li>
      <li><strong>"Actividad reciente"</strong> — los últimos movimientos, sin importar el tipo.</li>
    </ol>
    <p>En cualquiera de estas listas, dale clic al nombre del actor para abrir ese expediente completo.</p>
  `));

  secciones.push(manualStep(++n, 'Buscar y filtrar en "Expedientes"', `
    <ol>
      <li>Ve a <span class="tag">Expedientes</span> en el menú de la izquierda.</li>
      <li>Arriba hay una fila de "chips" (botones redondos): Todos, Activos, Concluidos, Con alerta, y luego uno por cada estatus que tengas capturado (Pagado, Federal, etc.). Dale clic al que quieras usar como filtro.</li>
      <li>A la derecha del todo está <span class="tag">+ Nuevo expediente</span> (lo explico en la sección 5).</li>
      <li>Arriba de todo, en la barra superior, está el buscador — escribe el nombre del actor, del demandado, el número de expediente, o el puesto, y la tabla se filtra sola mientras escribes.</li>
      <li>La tabla tiene columnas: Actor, Demandado, Expediente, Instancia, Socio, Estatus, Activo/Concluido, y Alerta/Amparo. Si no caben todas en tu pantalla, la tabla tiene scroll horizontal — desliza con el mouse o el trackpad hacia la derecha.</li>
      <li>Dale clic a cualquier fila para abrir ese expediente.</li>
    </ol>
  `));

  secciones.push(manualStep(++n, 'Un expediente por dentro — pestaña por pestaña', `
    <p>Al abrir cualquier expediente, arriba ves su nombre, contra quién demanda, el número de expediente, y una fila de pestañas. Aquí está cada una a detalle:</p>
    <p><strong><span class="tag">Informe del juicio</span></strong> — lo primero que ves. Arriba, en un recuadro, dice en qué etapa está el asunto ahora mismo y desde cuándo. Si hay una audiencia o un pago agendados, salen destacados justo debajo. Si el asunto lleva 30+ días sin movimiento, o parece atorado, también te avisa aquí. Más abajo están los datos generales (puesto, salario, instancia, teléfono, correo) y la bitácora de notas con fecha, con un cuadro de texto para agregar una nueva.</p>
    <p><strong><span class="tag">Editar datos</span></strong> — todos los campos del expediente en modo edición: nombre del actor, CURP, teléfono, correo, demandado, giro, domicilio, puesto, fechas, salarios, instancia, quién despidió, testigos, y los montos de la liquidación (indemnización, prima de antigüedad, vacaciones, prima vacacional, aguinaldo). Escribe el dato y dale <span class="tag">Guardar datos del expediente</span> al final. Cada cambio que hagas aquí queda registrado con tu nombre y la fecha en el Historial (lo ve solo el Administrador).</p>
    <p><strong><span class="tag">Documentos</span></strong> — sube y organiza los archivos de este asunto (constancia de no conciliación, demanda, contestación, pruebas, actas de audiencia...) por categoría. Acepta PDF, Word, Excel e imágenes, hasta 20 MB por archivo. Si subes una o varias imágenes (JPG/PNG) a la vez, cada una se abre primero en un visor donde puedes arrastrar el recuadro para ajustarlo a las orillas del documento y girarla con los botones <span class="tag">Girar izquierda</span>/<span class="tag">Girar derecha</span> si salió de lado o al revés — igual que las fotos tomadas con la cámara. Si eliges varias imágenes juntas, después de recortarlas todas se arman en un solo PDF, ya acomodadas en orden, y se sube ese único archivo. Los PDF e imágenes tienen botón <span class="tag">Ver</span> para abrirlos directo en una pestaña nueva sin descargarlos; Word y Excel solo se pueden descargar. Cualquiera con acceso a este expediente puede descargarlos o eliminarlos.</p>
    <p><strong><span class="tag">Etapas del juicio</span></strong> — el checklist completo del procedimiento (lo explico a detalle en la sección 6).</p>
    <p><strong><span class="tag">Prescripción</span></strong> — te dice si ya tienen la constancia de no conciliación, desde cuándo corre el plazo, cuántos días de suspensión hubo por la conciliación, y la fecha límite calculada para presentar la demanda, con los días que faltan.</p>
    <p><strong><span class="tag">Cálculo de liquidación</span></strong> — el desglose completo: indemnización de 90 días, prima de antigüedad, vacaciones, prima vacacional, aguinaldo, y si el asunto ya está en juicio, también salarios caídos e intereses. Al final hay un recuadro oscuro con el total general, y un botón <span class="tag">Extraer cálculo (PDF con desglose)</span> para imprimirlo o guardarlo como PDF — listo para presentarlo como propuesta, sin honorarios del despacho incluidos.</p>
    <p><strong><span class="tag">Cobros</span></strong> — solo aparece si el asunto tiene un convenio. Aquí ves el monto total y una lista de pagos, cada uno con su fecha programada, monto, casilla de "Cobrado" y fecha de cobro real. Puedes agregar más fechas de pago con <span class="tag">+ Agregar fecha de pago</span>.</p>
    <p><strong><span class="tag">Amparo</span></strong> — marca si el asunto tiene o podría tener amparo, la fecha de notificación de la sentencia, y el sistema te calcula el vencimiento de los 15 días hábiles automáticamente.</p>
    <p><strong><span class="tag">Pendientes</span></strong> — para cualquier término que no sea una etapa fija: objeciones, un desahogo con plazo de días, una audiencia con fecha ya señalada. Cada uno puede ser "por días" (capturas fecha de inicio + número de días + si son hábiles o naturales, y el sistema calcula el vencimiento) o "fecha fija".</p>
    <p><strong><span class="tag">Generar escrito</span></strong> — descarga en Word la demanda o cualquier otra plantilla que hayas subido (sección 9).</p>
    <p><strong><span class="tag">Hechos del despido</span></strong> — giro de la empresa, hora del despido, quién despidió y su puesto, testigos y sus domicilios, domicilio del demandado.</p>
    <p><strong><span class="tag">Gestión interna</span></strong> — registrar convenio/pago (sección 7), reasignar el socio responsable, escribir notas internas, marcar "cobro pendiente", y marcar el asunto como <strong>Concluido</strong>.</p>
    <p><strong><span class="tag">Historial de cambios</span></strong> — solo la ve el Administrador. Lista cada cambio hecho al expediente: quién, qué campo, el valor antes y después, y cuándo.</p>
  `));

  secciones.push(manualStep(++n, 'Dar de alta un expediente nuevo', `
    <ol>
      <li>Ve a <span class="tag">Expedientes</span>.</li>
      <li>Dale clic a <span class="tag">+ Nuevo expediente</span>, arriba a la derecha.</li>
      <li>Se abre la ficha en blanco, directo en "Editar datos", con el nombre temporal "Nuevo asunto (sin capturar)".</li>
      <li>Llena los campos que ya tengas — no hace falta llenarlos todos de una vez, puedes regresar después las veces que quieras.</li>
      <li>Dale <span class="tag">Guardar datos del expediente</span>.</li>
    </ol>
    <div class="warn2">El sistema nunca inventa un número de expediente ni ningún otro dato — todos los campos quedan vacíos hasta que tú los escribes a mano.</div>
  `));

  secciones.push(manualStep(++n, 'Marcar avances en "Etapas del juicio", paso a paso', `
    <ol>
      <li>Abre el expediente y ve a la pestaña <span class="tag">Etapas del juicio</span>.</li>
      <li>Vas a ver una lista de 15 etapas en orden: conciliación prejudicial, solicitud de conciliación, constancia de no conciliación, demanda presentada, prevención, demanda admitida, emplazamiento, contestación recibida, objeciones y réplica, contrarréplica, manifestaciones de 3 días, audiencia preliminar, audiencia de juicio, sentencia, y amparo directo.</li>
      <li>Cada una tiene: una casilla para marcarla como cumplida, y un campo de fecha.</li>
      <li>Cuando esa etapa ya ocurrió: marca la casilla y pon la fecha en que pasó.</li>
      <li><strong>"Prevención"</strong> solo aplica si el Tribunal la notifica por defectos u omisiones en la demanda — si no hubo prevención, déjala en blanco y marca directo "Demanda admitida".</li>
      <li><strong>Para las dos audiencias</strong> (preliminar y de juicio) vas a ver un campo extra, "Fecha agendada" — úsalo para poner la fecha en que está programada la audiencia, <em>aunque todavía no se celebre</em>. Eso hace que le aparezca automáticamente al cliente en su portal como "próxima audiencia", y a ti en la Agenda.</li>
      <li><strong>Para "Sentencia"</strong> vas a ver un menú desplegable de "Resultado": Favorable, Parcialmente favorable, o Desfavorable. Selecciónalo cuando ya sepas el resultado — esto alimenta la Tasa de éxito del despacho (sección 13).</li>
      <li>Cuando termines, dale <span class="tag">Guardar etapas</span> al final.</li>
      <li>Justo después de guardar, te va a aparecer el botón <span class="tag">📱 Avisar al cliente por WhatsApp</span> — es opcional, dale clic si quieres que se entere de inmediato.</li>
    </ol>
    <div class="tip">En cuanto marcas "Demanda presentada", el sistema deja de contarte la prescripción para ese asunto automáticamente — ya no tienes que revisarlo tú.</div>
  `));

  secciones.push(manualStep(++n, 'Registrar un convenio o pago, paso a paso', `
    <ol>
      <li>Abre el expediente y ve a <span class="tag">Gestión interna</span>.</li>
      <li>Arriba de todo está el bloque "Registrar convenio o pago". Marca la casilla "Hubo convenio o pago acordado en este asunto".</li>
      <li>Captura el <strong>monto</strong> y la <strong>fecha a pagar</strong>.</li>
      <li>Dale <span class="tag">Guardar convenio/pago</span>.</li>
      <li>El sistema te confirma "Guardado ✓ — ya está en Cobros y en la Agenda", y te aparece el botón para avisarle al cliente por WhatsApp.</li>
    </ol>
    <p><strong>Cuando el pago ya se reciba de verdad:</strong></p>
    <ol>
      <li>Ve a la pestaña <span class="tag">Cobros</span> del mismo expediente.</li>
      <li>Busca esa fecha de pago, marca la casilla <strong>Cobrado</strong>.</li>
      <li>Captura la <strong>fecha de cobro real</strong> (el sistema pone la de hoy si la dejas en blanco).</li>
      <li>Dale <span class="tag">Guardar cobros</span>.</li>
    </ol>
    <p>Ese último paso es el que hace que el dinero aparezca en "Ingresos por periodo" — si no marcas "Cobrado", el sistema lo sigue contando como pendiente para siempre.</p>
  `));

  secciones.push(manualStep(++n, 'Avisar al cliente por WhatsApp', `
    <p>Cada vez que guardas una etapa nueva, un convenio, o agregas una nota, te va a aparecer un botón <span class="tag">📱 Avisar al cliente por WhatsApp</span>.</p>
    <ol>
      <li>Dale clic.</li>
      <li>Se abre WhatsApp (web o app) con el mensaje ya escrito — en lenguaje simple, sin tecnicismos: en qué va su caso, qué sigue, y si hay audiencia o pago programado.</li>
      <li>Revísalo si quieres, y presiona enviar <strong>dentro de WhatsApp</strong>.</li>
    </ol>
    <div class="warn2">Esto no se manda solo — siempre tienes que confirmar el envío dentro de WhatsApp. Si el cliente no tiene teléfono capturado (o el formato no se entiende), el sistema te lo dice en vez de fallar en silencio; ve a "Editar datos" y captúralo.</div>
  `));

  secciones.push(manualStep(++n, 'La Agenda general', `
    <ol>
      <li>Ve a <span class="tag">Agenda general</span> en el menú.</li>
      <li>Arriba, en rojo, están las cosas <strong>vencidas</strong> — requieren atención ya.</li>
      <li>Abajo, los <strong>próximos eventos</strong>, ordenados por fecha: pagos pendientes, vencimientos de prescripción, audiencias, términos de amparo, y tus pendientes personalizados.</li>
      <li>Cada fila trae un botón (varía según el tipo: "Marcar cobrado", "Marcar demanda presentada", "Revisar etapas", etc.) para resolverlo directo desde ahí, sin tener que buscar el expediente.</li>
      <li>Dale clic al nombre del actor en cualquier fila para abrir ese expediente completo.</li>
    </ol>
    <p><strong><span class="tag">Google Calendar</span></strong> — arriba de todo hay un botón para conectar tu cuenta de Google. Una vez conectada, el botón "Sincronizar ahora" manda tus audiencias, pagos, vencimientos de prescripción y de amparo a tu Google Calendar como eventos de todo el día, con recordatorios. Es de un solo sentido: lo que edites directo en Google Calendar no se refleja de vuelta en el sistema — la fecha correcta siempre la manda el sistema. Los "Pendientes" personalizados no se sincronizan.</p>
  `));

  secciones.push(manualStep(++n, 'Generar un escrito en Word', `
    <ol>
      <li>Abre el expediente y ve a <span class="tag">Generar escrito</span>.</li>
      <li>Si falta algún dato importante (nombre, domicilio, salario, fechas), el sistema te lo dice antes de generarlo, para que lo completes en "Editar datos" si quieres.</li>
      <li>Elige qué plantilla usar — la demanda, o cualquier otra que un Administrador haya subido (contestación, promoción, etc.).</li>
      <li>Dale <span class="tag">Generar documento en Word (.docx)</span>.</li>
      <li>Se descarga un archivo de Word real (no una imagen ni un PDF), con el membrete del despacho y todos los datos del expediente ya llenados en el lugar correcto.</li>
      <li>Ábrelo en Word como cualquier documento — puedes editarlo libremente antes de presentarlo.</li>
    </ol>
  `));

  secciones.push(manualStep(++n, 'Alertas de prescripción — vista completa', `
    <ol>
      <li>Ve a <span class="tag">Alertas de prescripción</span> en el menú.</li>
      <li>Están separadas en tres bloques: 🔴 Críticas (10 días o menos), 🟡 Próximas (11 a 30 días), 🟢 Con margen (más de 30 días).</li>
      <li>Abajo hay un bloque "Sin riesgo de prescripción (ya superada)" — asuntos donde ya se presentó la demanda o ya hay convenio, así que el plazo dejó de correr.</li>
      <li>Dale clic a cualquiera para abrir el expediente y ver el detalle completo en la pestaña "Prescripción".</li>
    </ol>
  `));

  secciones.push(manualStep(++n, 'Reporte ejecutivo, Ingresos, Empresas demandadas y Tasa de éxito', `
    <p><strong>Reporte ejecutivo (PDF)</strong> — botón arriba del Tablero. Genera un documento con el resumen general de tus asuntos, lo cobrado en el mes, el desglose por socio, tu tasa de éxito, y las empresas que más te demandan seguido. Útil para imprimir cada mes o mandarlo a quien lo pida.</p>
    <p><strong><span class="tag">Ingresos por periodo</span></strong> — elige el periodo (este mes, mes anterior, este año, todo el histórico, o uno personalizado con fecha desde/hasta) y ves el total cobrado, cuántos pagos fueron, y el desglose por socio. Si eres Administrador, puedes filtrar por un socio específico con el menú que aparece arriba a la derecha.</p>
    <p><strong><span class="tag">Empresas demandadas</span></strong> — agrupa tus asuntos por la empresa demandada, para que veas cuáles se repiten, cuánto han pagado en convenio, y el promedio. Dale clic a cualquier fila para ver esos asuntos en Expedientes.</p>
    <p><strong><span class="tag">Tasa de éxito</span></strong> — de todos los asuntos ya concluidos (convenio pagado, sentencia con resultado capturado, o cliente desistió), qué porcentaje se resolvió a favor. Solo cuenta lo que ya está resuelto — un asunto todavía en trámite no afecta esta cifra.</p>
  `));

  secciones.push(manualStep(++n, 'Solo para el Administrador', `
    <p><strong><span class="tag">Equipo</span></strong> — agregar socios nuevos, renombrarlos, restablecer contraseñas, y ver el respaldo completo de toda la información (descargar y restaurar).</p>
    <p><strong><span class="tag">Formato de demanda</span></strong> — descargar la plantilla de Word actual, editarla como cualquier documento, y volver a subirla para que el sistema la use en todas las demandas nuevas. Ahí mismo, más abajo, puedes subir cuantas plantillas adicionales quieras (contestación, promoción, oficio...) para usarlas desde "Generar escrito" en cualquier expediente.</p>
    <p><strong><span class="tag">Días inhábiles</span></strong> — el calendario que el sistema usa para calcular automáticamente los vencimientos de términos (etapas del expediente, amparo, pendientes). Ya viene con los descansos obligatorios de ley; agrega ahí los recesos propios de cada tribunal en cuanto los confirmes.</p>
    <p><strong>Historial de cambios</strong> — dentro de cada expediente, pestaña visible solo para ti: quién cambió qué, cuándo, y qué decía antes.</p>
    <div class="tip">Como Administrador ves todos los expedientes de todo el equipo. Cada socio asignado solo ve los suyos.</div>
  `));

  secciones.push(manualStep(++n, 'Preguntas frecuentes', `
    <p><strong>¿Por qué no veo todos los expedientes, solo algunos?</strong><br>Porque cada socio asignado ve únicamente los asuntos que tiene a su cargo. Solo el Administrador ve todo. Si crees que falta algo, pídele al Administrador que revise a quién está asignado ese expediente.</p>
    <p><strong>¿Puedo deshacer un cambio?</strong><br>No hay un botón de "deshacer", pero el Administrador puede ver el historial completo de cambios de cada expediente en la pestaña "Historial de cambios".</p>
    <p><strong>¿Qué pasa si cierro el sistema sin guardar?</strong><br>Se pierde lo que no hayas guardado con el botón correspondiente. Guarda seguido, sobre todo después de capturar varios campos.</p>
    <p><strong>¿Los cálculos son definitivos?</strong><br>No — son de apoyo. Siempre hay que verificarlos contra el criterio real del Tribunal antes de presentarlos.</p>
    <p><strong>¿El WhatsApp se manda solo?</strong><br>No. Siempre tienes que confirmar el envío dentro de la app de WhatsApp — el sistema solo prepara el mensaje.</p>
    <p><strong>¿Qué hago si un dato se ve mal (por ejemplo un cálculo con un número absurdo)?</strong><br>Revisa el salario diario integrado en "Editar datos" — es la causa más común. Si sigue viéndose mal, avísale al Administrador.</p>
  `));

  secciones.push(manualStep(++n, 'Instalar el sistema en tu celular', `
    <p>El sistema se puede "instalar" como si fuera una app, sin pasar por ninguna tienda de aplicaciones — queda un ícono en tu pantalla de inicio y se abre a pantalla completa.</p>
    <p><strong>Android (Chrome):</strong> entra a la página normalmente. Te va a salir un aviso abajo que dice "Instalar app" o "Añadir a pantalla de inicio" — confírmalo. Si no sale solo, ve al menú (⋮ arriba a la derecha de Chrome) → "Instalar app".</p>
    <p><strong>iPhone (Safari):</strong> entra a la página, toca el ícono de compartir (el cuadrito con la flecha hacia arriba, abajo de la pantalla) → "Añadir a pantalla de inicio".</p>
    <p>Después de instalarlo sigues entrando con tu mismo usuario y contraseña de siempre — no es una cuenta aparte, es el mismo sistema con un acceso más rápido.</p>
  `));

  return `
  <div class="notice" style="margin-bottom:18px;">Guía paso a paso del sistema, pestaña por pestaña y botón por botón. Dale clic a cualquier sección para abrirla — puedes tener varias abiertas a la vez.</div>
  ${secciones.join("")}
  `;
}

function tasaExitoHTML(){
  const list = visibleCases();
  const conResultado = list.map(k=>({k, r:resultadoAsunto(k)})).filter(x=>x.r);
  const sinResultado = list.length - conResultado.length;

  const conteos = {};
  conResultado.forEach(x=>{ conteos[x.r] = (conteos[x.r]||0) + 1; });
  const exitosos = conResultado.filter(x=> RESULTADO_LABEL[x.r].exito === true).length;
  const noExitosos = conResultado.filter(x=> RESULTADO_LABEL[x.r].exito === false).length;
  const base = exitosos + noExitosos; // el desistimiento no cuenta ni a favor ni en contra
  const tasa = base>0 ? (exitosos/base*100) : null;

  return `
  <div class="notice" style="margin-bottom:16px;">Se calcula solo sobre asuntos con un resultado ya registrado — convenio pagado, sentencia con resultado capturado (pestaña Etapas → Sentencia), o cliente desistió. Los ${sinResultado} asunto(s) todavía en trámite no se cuentan; nada se supone aquí.</div>
  <div class="stat-grid" style="grid-template-columns:repeat(3,1fr);">
    <div class="stat-card ok"><div class="bar"></div><div class="num">${tasa!=null? tasa.toFixed(0)+'%' : '—'}</div><div class="label">Tasa de éxito (convenios + sentencias favorables o parciales, sobre casos con resultado a favor o en contra)</div></div>
    <div class="stat-card"><div class="bar"></div><div class="num">${conResultado.length}</div><div class="label">Asuntos con resultado registrado</div></div>
    <div class="stat-card warn"><div class="bar"></div><div class="num">${sinResultado}</div><div class="label">Todavía en trámite (no cuentan para la tasa)</div></div>
  </div>
  <div class="panel">
    <div class="panel-head"><h3>Desglose por resultado</h3></div>
    <div class="panel-body" style="padding:0;">
      <table><thead><tr><th>Resultado</th><th>Cantidad</th><th>% de los concluidos</th></tr></thead>
      <tbody>${Object.keys(RESULTADO_LABEL).map(key=>{
        const n = conteos[key]||0;
        const pct = conResultado.length>0 ? (n/conResultado.length*100) : 0;
        const info = RESULTADO_LABEL[key];
        return `<tr><td><span style="display:inline-block; width:9px; height:9px; border-radius:50%; background:${info.color}; margin-right:8px;"></span>${info.label}</td><td><strong>${n}</strong></td><td>${n>0? pct.toFixed(0)+'%':'—'}</td></tr>`;
      }).join("")}</tbody></table>
    </div>
  </div>
  <div class="notice" style="max-width:100%;">El desistimiento del cliente no se cuenta ni a favor ni en contra de la tasa de éxito, porque no refleja el mérito del caso. Para que esta cifra sea confiable, registra el resultado de la sentencia en la pestaña "Etapas del juicio" de cada expediente en cuanto se resuelva.</div>
  `;
}// Última fecha de MOVIMIENTO REAL del asunto (29 nov 2026, decisión del Lic.):
// etapa con fecha, último acuerdo (boletín no descartado o documento de
// acuerdo), pendiente cumplido, pago cobrado o nota de bitácora del abogado.
// YA NO cuenta el historial: ahí también anotan la IA y el sistema todos los
// días (auditoría, revisor de términos, Google Calendar) y cualquier edición
// de datos, y eso hacía que ningún asunto saliera "sin movimiento".
function fechaUltimaActividad(kase){
  const meta = getMeta(kase.id);
  let fechas = [];
  Object.values(meta.etapas).forEach(e=>{ if(e && e.fecha) fechas.push(String(e.fecha).slice(0,10)); });
  if(meta.ultimo_acuerdo_fecha) fechas.push(String(meta.ultimo_acuerdo_fecha).slice(0,10));
  (meta.pendientes||[]).forEach(p=>{ if(p.cumplido && p.fecha_inicio) fechas.push(String(p.fecha_inicio).slice(0,10)); });
  (meta.pagos||[]).forEach(p=>{ if(p.cobrado && p.fecha) fechas.push(String(p.fecha).slice(0,10)); });
  (meta.notas_bitacora||[]).forEach(n=>{ if(n.fecha) fechas.push(dateToISO(new Date(n.fecha))); });
  if(kase.fecha_baja) fechas.push(kase.fecha_baja);
  if(!fechas.length) return null;
  return fechas.filter(Boolean).sort().reverse()[0];
}

// Juicios activos (demanda ya presentada) sin ninguna actividad registrada en
// más de 30 días — posible aviso de que el asunto se atoró en el Tribunal.
// Cualquier asunto activo (no concluido) sin ninguna actividad registrada en
// más de 30 días — antes solo se revisaba para juicios, ahora aplica a
// cualquier etapa (conciliación, espera de audiencia, lo que sea) porque un
// caso "olvidado" en conciliación es igual de grave para el cliente.
function juicioDetenido(kase){
  if(estaConcluido(kase)) return null;
  // Con una audiencia/etapa agendada a futuro (ej. marzo 2027) NO es atraso:
  // el asunto está esperando al Tribunal (decisión del Lic., 29 nov 2026).
  if(proximaFechaAgendada(kase)) return null;
  const ultima = fechaUltimaActividad(kase);
  if(!ultima) return null;
  const today = new Date(); today.setHours(0,0,0,0);
  const dias = daysBetween(parseDate(ultima), today);
  if(dias >= 30) return {ultima, dias};
  return null;
}

function proximaFechaAgendada(kase){
  const d = new Date();
  const hoy = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; // fecha local, no UTC
  const fechas = Object.values(getMeta(kase.id).etapas || {})
    .filter(e=> e && !e.fecha && e.fecha_programada && String(e.fecha_programada).slice(0,10) >= hoy)
    .map(e=> String(e.fecha_programada).slice(0,10)).sort();
  return fechas[0] || null;
}

function alertLevel(kase){
  const stage = caseStage(kase);
  if(stage === "pagado" || stage === "desistio") return "closed";
  if(stage === "convenio") return "convenio";
  if(stage === "juicio") return "interrumpida";
  const p = computePrescripcion(kase);
  if(!p) return "unknown";
  if(p.daysLeft <= 10) return "crit";
  if(p.daysLeft <= 30) return "warn";
  return "ok";
}

// ---------------------------------------------------------------
// Extracción aproximada de montos ($) de las notas de status
// ---------------------------------------------------------------
const MESES = {enero:1,febrero:2,marzo:3,abril:4,mayo:5,junio:6,julio:7,agosto:8,septiembre:9,setiembre:9,octubre:10,noviembre:11,diciembre:12};
function extractFechasMencionadas(text){
  if(!text) return [];
  const out = [];
  const re = /(\d{1,2})\s*(?:de)?\s*([a-záéíóú]+)\s*(?:de)?\s*(\d{4})/gi;
  let m;
  while((m = re.exec(text)) !== null){
    const mes = MESES[m[2].toLowerCase()];
    if(mes){
      const dd = String(m[1]).padStart(2,'0');
      const mm = String(mes).padStart(2,'0');
      out.push(`${m[3]}-${mm}-${dd}`);
    }
  }
  // también admite DD-MM-YYYY explícito
  const re2 = /\b(\d{2})-(\d{2})-(\d{4})\b/g;
  while((m = re2.exec(text)) !== null){ out.push(`${m[3]}-${m[2]}-${m[1]}`); }
  return [...new Set(out)];
}

function extractMonto(text){
  if(!text) return null;
  const matches = text.match(/\$\s?[\d,]+(\.\d{1,2})?/g);
  if(!matches || !matches.length) return null;
  const nums = matches.map(m=> parseFloat(m.replace(/[\$,\s]/g,'')) ).filter(n=>!isNaN(n));
  if(!nums.length) return null;
  return Math.max(...nums);
}

// ---------------------------------------------------------------
// Datos: todo vive en MySQL. refreshBootstrap() trae del servidor los
// expedientes visibles para el usuario actual (ya filtrados por rol) y el
// equipo, y se llama al iniciar sesión y después de cada guardado.
// ---------------------------------------------------------------
let EQUIPO = [];
let USUARIOS_ADMIN = []; // detalle completo (correo, activo, etc.) — solo lo usa la vista "Equipo" del Administrador
let DIAS_INHABILES = []; // {id, fecha, descripcion, ambito} — ver pantalla "Días inhábiles"
let ASESORIAS_POR_MES = []; // {mes:'YYYY-MM', vendidas, total, por_monto:[{monto,vendidas,total}]} — asesorías $299/$399 vendidas, ver panel en "Ingresos por periodo"
let ASESORIA_MES_ABIERTO = null; // 'YYYY-MM' del mes desplegado en ese panel, o null si ninguno
async function loadAsesoriasPorMes(){
  try{ ASESORIAS_POR_MES = (await api('GET', 'asesorias_ingresos_mensual.php')).meses; }
  catch(e){ ASESORIAS_POR_MES = []; }
}

// Horarios semanales propios para atender asesorías telefónicas de pago —
// ver panel "Mi disponibilidad para asesorías" dentro de Agenda general.
let DISPONIBILIDAD = []; // {id, dia_semana (1=lunes..7=domingo), hora_inicio, hora_fin}
let DISPONIBILIDAD_ABIERTA = false; // si el panel está desplegado
const DIA_SEMANA_LABEL = {1:'Lunes', 2:'Martes', 3:'Miércoles', 4:'Jueves', 5:'Viernes', 6:'Sábado', 7:'Domingo'};

// Próximas asesorías agendadas (pagadas o con pago pendiente) — ver panel
// dentro de Agenda general.
let CITAS = [];

// Estado de la cuenta propia del Portal Federal (PJF) — ver pantalla "Mi
// cuenta". El robot Federal usa las cuentas guardadas por cada abogado
// para revisar los expedientes de todos, no solo de uno.
let PJF_CREDENCIALES = null;
async function loadPjfCredenciales(){
  try{
    const d = await api('GET', 'pjf_credenciales_get.php');
    PJF_CREDENCIALES = d;
  }catch(e){ PJF_CREDENCIALES = null; }
}

// Igual que PJF_CREDENCIALES pero para el correo de notificaciones
// electrónicas de Edomex (mail.pjedomex.gob.mx) -- el robot nuevo
// (robots/edomex_correo) usa las cuentas guardadas por cada abogado.
let EDOMEX_CORREO_CREDENCIALES = null;
async function loadEdomexCorreoCredenciales(){
  try{
    const d = await api('GET', 'edomex_correo_credenciales_get.php');
    EDOMEX_CORREO_CREDENCIALES = d;
  }catch(e){ EDOMEX_CORREO_CREDENCIALES = null; }
}

// Igual que EDOMEX_CORREO_CREDENCIALES pero para el Buzón Electrónico
// Laboral del PJCDMX (buzonelectronicolaboral.poderjudicialcdmx.gob.mx) --
// el robot nuevo (robots/cdmx_buzon) usa las cuentas guardadas por cada
// abogado.
let CDMX_BUZON_CREDENCIALES = null;
async function loadCdmxBuzonCredenciales(){
  try{
    const d = await api('GET', 'cdmx_buzon_credenciales_get.php');
    CDMX_BUZON_CREDENCIALES = d;
  }catch(e){ CDMX_BUZON_CREDENCIALES = null; }
}

// Avisos de boletín/lista de acuerdos por expediente — registrados a mano
// o encontrados por los robots de monitoreo automático (Federal, CDMX,
// Edomex). Ver api/avisos_*.php.
let AVISOS_BOLETIN = [];
const FUENTE_BOLETIN_LABEL = {
  cdmx_local: 'Tribunales Laborales locales — CDMX',
  edomex_local: 'Tribunales Laborales locales — Estado de México',
  federal_laboral: 'Tribunales Laborales Federales',
  otro: 'Otra fuente',
};
// Catálogo de Tribunales Colegiados en Materia de Trabajo -- solo Primer
// Circuito (CDMX) y Segundo Circuito (Estado de México), que es donde
// opera el despacho. Nombres oficiales verificados (Consejo de la
// Judicatura Federal / vLex) -- si algún día se crea un tribunal nuevo
// que no aparezca aquí, "Otro / no está en la lista" cubre ese caso sin
// bloquear la captura. El nombre exacto que quede guardado es lo que el
// robot Federal muestra en el resumen del aviso -- no afecta si encuentra
// o no el acuerdo (eso depende solo del número de expediente del amparo).
const AMPARO_TRIBUNAL_OTRO = 'otro';
const AMPARO_TRIBUNALES = {
  primero: [
    'Primer Tribunal Colegiado en Materia de Trabajo del Primer Circuito',
    'Segundo Tribunal Colegiado en Materia de Trabajo del Primer Circuito',
    'Tercer Tribunal Colegiado en Materia de Trabajo del Primer Circuito',
    'Cuarto Tribunal Colegiado en Materia de Trabajo del Primer Circuito',
    'Quinto Tribunal Colegiado en Materia de Trabajo del Primer Circuito',
    'Sexto Tribunal Colegiado en Materia de Trabajo del Primer Circuito',
    'Séptimo Tribunal Colegiado en Materia de Trabajo del Primer Circuito',
    'Octavo Tribunal Colegiado en Materia de Trabajo del Primer Circuito',
    'Noveno Tribunal Colegiado en Materia de Trabajo del Primer Circuito',
    'Décimo Tribunal Colegiado en Materia de Trabajo del Primer Circuito',
    'Décimo Primer Tribunal Colegiado en Materia de Trabajo del Primer Circuito',
    'Décimo Segundo Tribunal Colegiado en Materia de Trabajo del Primer Circuito',
    'Décimo Tercer Tribunal Colegiado en Materia de Trabajo del Primer Circuito',
    'Décimo Cuarto Tribunal Colegiado en Materia de Trabajo del Primer Circuito',
    'Décimo Quinto Tribunal Colegiado en Materia de Trabajo del Primer Circuito',
    'Décimo Sexto Tribunal Colegiado en Materia de Trabajo del Primer Circuito',
  ],
  segundo: [
    'Primer Tribunal Colegiado en Materia de Trabajo del Segundo Circuito',
    'Segundo Tribunal Colegiado en Materia de Trabajo del Segundo Circuito',
    'Tercer Tribunal Colegiado en Materia de Trabajo del Segundo Circuito',
  ],
};
function amparoCircuitoDeTribunal(tribunal){
  if(!tribunal) return '';
  if(AMPARO_TRIBUNALES.primero.includes(tribunal)) return 'primero';
  if(AMPARO_TRIBUNALES.segundo.includes(tribunal)) return 'segundo';
  return '';
}
function amparoTribunalOptionsHTML(circuito, tribunalActual){
  const lista = AMPARO_TRIBUNALES[circuito] || [];
  const esConocido = lista.includes(tribunalActual);
  let opts = '<option value="">Selecciona...</option>';
  opts += lista.map(t=>`<option value="${escapeHTML(t)}" ${t===tribunalActual?'selected':''}>${escapeHTML(t)}</option>`).join('');
  opts += `<option value="${AMPARO_TRIBUNAL_OTRO}" ${(tribunalActual && !esConocido)?'selected':''}>Otro / no está en la lista</option>`;
  return opts;
}

// (6-dic-2026, decisión del Lic.) Instancias del amparo: hasta 5 renglones
// (amparo directo, adhesivo, indirecto, revisión, queja, reclamación, amparo
// directo en revisión ante la SCJN). [nombre, días hábiles, fundamento];
// 0 días = sin cómputo aquí (el amparo directo usa la fecha de notificación de
// la sentencia de arriba). Mantener igual que AMPARO_INSTANCIA_TIPOS en
// api/expediente_helpers.php.
const AMPARO_INSTANCIAS_MAX = 5;
const AMPARO_INSTANCIA_TIPOS = {
  amparo_directo:   ['Amparo directo', 0, ''],
  amparo_adhesivo:  ['Amparo adhesivo', 15, 'Art. 181 Ley de Amparo'],
  amparo_indirecto: ['Amparo indirecto', 15, 'Art. 17 Ley de Amparo'],
  revision:         ['Recurso de revisión', 10, 'Art. 86 Ley de Amparo'],
  adr:              ['Amparo directo en revisión (SCJN)', 10, 'Art. 86 Ley de Amparo'],
  queja:            ['Recurso de queja', 5, 'Art. 98 Ley de Amparo'],
  queja_suspension: ['Queja contra suspensión de plano o provisional', 2, 'Art. 98, fracc. I, Ley de Amparo'],
  reclamacion:      ['Recurso de reclamación', 3, 'Art. 104 Ley de Amparo'],
  otro:             ['Otro', 0, ''],
};
const AMPARO_ORGANOS_SCJN = [
  'Suprema Corte de Justicia de la Nación — Pleno',
  'Suprema Corte de Justicia de la Nación — Primera Sala',
  'Suprema Corte de Justicia de la Nación — Segunda Sala',
];
function amparoInstanciasDeMeta(meta){
  const arr = Array.isArray(meta.amparo_instancias) ? meta.amparo_instancias.slice(0, AMPARO_INSTANCIAS_MAX) : [];
  if(!arr.length && (meta.amparo_expediente || meta.amparo_tribunal)){
    arr.push({tipo:'amparo_directo', organo: meta.amparo_tribunal||'', expediente: meta.amparo_expediente||'', fecha_notif:'', fecha_presentacion:'', presentado:false});
  }
  return arr;
}
function computeInstanciaDeadline(ins){
  const def = AMPARO_INSTANCIA_TIPOS[ins.tipo];
  if(!def || !def[1] || ins.presentado || !ins.fecha_notif) return null;
  const fn = parseDate(ins.fecha_notif);
  if(!fn) return null;
  const deadline = addBusinessDays(addDaysDate(fn,1), def[1]);
  const today = new Date(); today.setHours(0,0,0,0);
  return {deadline, daysLeft: daysBetween(today, deadline), dias: def[1], fundamento: def[2]};
}
function amparoOrganoOptionsHTML(actual){
  const todos = [...AMPARO_TRIBUNALES.primero, ...AMPARO_TRIBUNALES.segundo, ...AMPARO_ORGANOS_SCJN];
  const conocido = todos.includes(actual);
  const opt = t => `<option value="${escapeHTML(t)}" ${t===actual?'selected':''}>${escapeHTML(t)}</option>`;
  return `<option value="">Selecciona...</option>
    <optgroup label="Suprema Corte">${AMPARO_ORGANOS_SCJN.map(opt).join('')}</optgroup>
    <optgroup label="Primer Circuito (Ciudad de México)">${AMPARO_TRIBUNALES.primero.map(opt).join('')}</optgroup>
    <optgroup label="Segundo Circuito (Estado de México)">${AMPARO_TRIBUNALES.segundo.map(opt).join('')}</optgroup>
    <option value="${AMPARO_TRIBUNAL_OTRO}" ${(actual && !conocido)?'selected':''}>Otro (Juzgado de Distrito u otro): escribirlo</option>`;
}
function amparoInstanciaRenglonHTML(ins, n){
  ins = ins || {};
  const todos = [...AMPARO_TRIBUNALES.primero, ...AMPARO_TRIBUNALES.segundo, ...AMPARO_ORGANOS_SCJN];
  const otro = ins.organo && !todos.includes(ins.organo);
  const d = computeInstanciaDeadline(ins);
  const def = AMPARO_INSTANCIA_TIPOS[ins.tipo];
  const sinPlazo = ins.tipo === 'amparo_directo' ? 'El plazo del amparo directo se calcula arriba (fecha de notificación de la sentencia).'
    : (def && def[1] && !ins.presentado ? 'Captura la fecha de notificación para calcular el plazo.' : '');
  return `
  <div class="amparo-instancia" data-n="${n}" style="border:1px solid var(--border); border-radius:10px; padding:12px 14px; margin-bottom:10px; background:${(ins.tipo||ins.expediente)?'#fff':'var(--parchment)'};">
    <div style="font-weight:700; font-size:12.5px; color:var(--ink); margin-bottom:8px;">Instancia ${n+1}</div>
    <div class="grid2">
      <div class="field"><label>Tipo</label>
        <select class="ai-tipo"><option value="">Selecciona...</option>${Object.entries(AMPARO_INSTANCIA_TIPOS).map(([k,v])=>`<option value="${k}" ${ins.tipo===k?'selected':''}>${escapeHTML(v[0])}${v[1]?` (${v[1]} días)`:''}</option>`).join('')}</select></div>
      <div class="field"><label>Número de expediente</label>
        <input type="text" class="ai-exp" placeholder="Ej. 123/2026 (como sale en el portal)" value="${escapeHTML(ins.expediente||'')}"></div>
    </div>
    <div class="field" style="margin-top:8px;"><label>Tribunal / Juzgado / SCJN</label>
      <select class="ai-organo">${amparoOrganoOptionsHTML(ins.organo||'')}</select>
      <input type="text" class="ai-organo-otro" placeholder="Nombre completo del órgano" value="${otro?escapeHTML(ins.organo):''}" style="margin-top:6px; ${otro?'':'display:none;'}"></div>
    <div class="grid2" style="margin-top:8px;">
      <div class="field"><label>Fecha de notificación de lo que se impugna (para el plazo; vacío si lo promueve la contraparte)</label>
        <input type="date" class="ai-notif" value="${escapeHTML(ins.fecha_notif||'')}"></div>
      <div class="field"><label>Fecha de presentación (opcional)</label>
        <input type="date" class="ai-pres" value="${escapeHTML(ins.fecha_presentacion||'')}"></div>
    </div>
    <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-top:8px; font-size:12.5px;">
      <label style="display:flex; align-items:center; gap:6px;"><input type="checkbox" class="ai-presentado" ${ins.presentado?'checked':''}> Ya se presentó</label>
      <span style="font-weight:700; color:${d && d.daysLeft<=3?'var(--red)':'var(--ink)'};">${d ? `Vence ${fmtDate(dateToISO(d.deadline))} (${d.daysLeft} d.) — ${d.dias} días hábiles, ${escapeHTML(d.fundamento)}` : `<span style="font-weight:400; color:var(--gray);">${escapeHTML(sinPlazo)}</span>`}</span>
    </div>
  </div>`;
}
function leerAmparoInstancias(){
  return Array.from(document.querySelectorAll('.amparo-instancia')).map(el=>{
    const sel = el.querySelector('.ai-organo').value;
    const organo = sel === AMPARO_TRIBUNAL_OTRO ? el.querySelector('.ai-organo-otro').value.trim() : sel;
    return {
      tipo: el.querySelector('.ai-tipo').value,
      organo,
      expediente: el.querySelector('.ai-exp').value.trim(),
      fecha_notif: el.querySelector('.ai-notif').value,
      fecha_presentacion: el.querySelector('.ai-pres').value,
      presentado: el.querySelector('.ai-presentado').checked || !!el.querySelector('.ai-pres').value,
    };
  }).filter(r=> r.tipo || r.organo || r.expediente || r.fecha_notif);
}

function avisosNuevosCount(){ return AVISOS_BOLETIN.filter(a=>a.estado==='nuevo').length; }
function avisosDeExpediente(id){ return AVISOS_BOLETIN.filter(a=>a.expediente_id===id); }

// Lo que la IA leyó del acuerdo real (ver ia_analizar_acuerdo_boletin() en
// el servidor, cron_analizar_acuerdos_ia.php) -- aparece debajo del
// resumen genérico del robot cuando ya se analizó. Si además la IA llenó
// sola una etapa (ia_aplicado), lo marca con una insignia aparte para que
// quede claro que fue automático y el abogado pueda corregirlo desde
// "Etapas del juicio" si hiciera falta.
function etapaLabelPorKey(key){
  const def = ETAPAS_DEF.find(e=>e.key===key);
  return def ? def.label : key;
}
function avisoIaHTML(a){
  if(!a.ia_resumen){
    // Bug real reportado por el usuario (24 nov 2026, Exp. 388/2026,
    // Acuerdos No. 7 y 8 del Tribunal Federal): el robot reportó el aviso
    // pero no logró adjuntar el PDF (patrón ya documentado varias veces en
    // CLAUDE.md -- descargas de PDF fallidas en el Portal Federal). Sin
    // documento no hay nada que la IA pueda leer, así que
    // cron_analizar_acuerdos_ia.php nunca llega a analizarlo ni a llenar
    // ninguna etapa sola -- y la tarjeta se veía EXACTAMENTE igual que una
    // ya procesada, así que un abogado le podía dar "Marcar revisado" sin
    // darse cuenta de que faltaba el documento real. Ahora se avisa aquí
    // mismo: el abogado puede subir el PDF a mano desde "Documentos"
    // (categoría "Acuerdo (boletín)") -- cron_analizar_documentos_ia.php
    // SÍ lo analiza con IA igual, sin necesitar que venga de un robot.
    if(!a.documento_id && a.origen==='automatico'){
      return `<div class="aviso-ia" style="color:var(--red);">⚠ El robot no pudo adjuntar el documento de este acuerdo -- consíguelo a mano en el portal de origen y súbelo en "Documentos" (categoría "Acuerdo (boletín)") para que la IA lo lea y actualice el expediente.</div>`;
    }
    return '';
  }
  return `<div class="aviso-ia">🤖 ${escapeHTML(a.ia_resumen)}${a.ia_aplicado && a.ia_etapa_sugerida ? ` <span class="badge ok">✓ etapa actualizada sola: ${escapeHTML(etapaLabelPorKey(a.ia_etapa_sugerida))}</span>` : ''}</div>`;
}
function documentoIaHTML(d){
  if(!d.ia_resumen) return '';
  // Sugerencia de categoría (11 nov 2026, pedido explícito del usuario) --
  // a diferencia de una etapa llenada sola, esto SIEMPRE requiere un tap
  // de confirmación (hoy no hay forma de deshacerlo desde la UI salvo
  // borrando el documento) -- ver documentos_recategorizar.php.
  const sugerenciaCategoria = d.ia_categoria_sugerida ? `
    <div style="margin-top:4px; font-size:11.5px; color:var(--ink);">📁 ¿Categoría: <strong>${escapeHTML(CATEGORIA_DOCUMENTO_LABEL[d.ia_categoria_sugerida] || d.ia_categoria_sugerida)}</strong>? <button class="btn secondary" data-documento-recategorizar="${d.id}" style="padding:2px 8px; font-size:11px; margin-left:4px;">Usar</button></div>` : '';
  return `<div class="aviso-ia" style="margin-top:4px;">🤖 ${escapeHTML(d.ia_resumen)}${d.ia_aplicado && d.ia_etapa_sugerida ? ` <span class="badge ok">✓ etapa actualizada sola: ${escapeHTML(etapaLabelPorKey(d.ia_etapa_sugerida))}</span>` : ''}${sugerenciaCategoria}</div>`;
}
async function loadAvisosBoletin(){
  try{
    const d = await api('GET', 'avisos_list.php');
    AVISOS_BOLETIN = d.avisos;
  }catch(e){ AVISOS_BOLETIN = []; }
}

// Preguntas del supervisor de IA (ver cron_generar_preguntas_supervisor.php):
// por cada "posible atraso" (buildAgendaEntries(), tipo 'atraso') sin
// resolver, la IA ya redactó una pregunta concreta. Al principio se pidió
// explícitamente SIN push (que solo aparecieran al entrar al sistema) --
// el usuario cambió de opinión el 10 nov 2026 y pidió que cada pregunta
// nueva sí mande un push con link directo a contestarla (ver
// abrirPreguntaDesdeNotificacion() y el push que manda
// cron_generar_preguntas_supervisor.php).
let SUPERVISOR_PREGUNTAS = [];
// Id de una pregunta a la que hay que llevar la vista y enfocar su
// textarea en cuanto se renderice "preguntas_abogado" (viene de abrir el
// sistema desde el push de una pregunta nueva) -- se limpia solo después
// de usarse una vez, para no volver a hacer scroll en renders futuros.
let PREGUNTA_ENFOCAR = null;
async function loadSupervisorPreguntas(){
  try{
    const d = await api('GET', 'supervisor_preguntas_list.php');
    SUPERVISOR_PREGUNTAS = d.preguntas;
  }catch(e){ SUPERVISOR_PREGUNTAS = []; }
}
// Sugerencias de Google Calendar por confirmar (11 nov 2026, ver
// cron_leer_google_calendar.php) -- mismo panel que "Preguntas al
// abogado", nunca se aplican solas (texto libre de un evento, puede haber
// tocayos/errores de dedo).
let GOOGLE_CALENDARIO_SUGERENCIAS = [];
async function loadGoogleCalendarioSugerencias(){
  try{
    const d = await api('GET', 'google_calendario_sugerencias_list.php');
    GOOGLE_CALENDARIO_SUGERENCIAS = d.sugerencias;
  }catch(e){ GOOGLE_CALENDARIO_SUGERENCIAS = []; }
}
// Panel "Posibles irregularidades" (12 nov 2026, cron_qa_irregularidades.php,
// corre 1 vez por semana) -- mismo panel que "Preguntas al abogado", nunca
// se corrigen solas: "Corregir" solo navega a Etapas del juicio, "Está
// bien, no es error" descarta.
let IRREGULARIDADES = [];
async function loadIrregularidades(){
  try{
    const d = await api('GET', 'qa_irregularidades_list.php');
    IRREGULARIDADES = d.irregularidades;
  }catch(e){ IRREGULARIDADES = []; }
}
// Mapeo de sub-calendarios de Google → abogado (11 nov 2026, solo
// Administrador, ver "Equipo"). GOOGLE_CALENDARIOS_DISPONIBLES solo se
// carga bajo demanda (botón) -- llamar a la API de Google en cada render
// sería lento e innecesario.
let GOOGLE_CALENDARIOS_MAPEO = [];
let GOOGLE_CALENDARIOS_DISPONIBLES = null; // null = todavía no se ha pedido la lista
async function loadGoogleCalendariosMapeo(){
  try{
    const d = await api('GET', 'google_calendarios_mapeo_listar.php');
    GOOGLE_CALENDARIOS_MAPEO = d.mapeo;
  }catch(e){ GOOGLE_CALENDARIOS_MAPEO = []; }
}
// Panel de monitoreo "Actividad de la IA" (11 nov 2026, pedido explícito
// del usuario: "una sección donde podamos ver los cambios que ha hecho
// la IA para monitorear lo que está haciendo") -- ver api/ia_actividad_list.php.
let IA_ACTIVIDAD = [];
async function loadIaActividad(){
  try{
    const d = await api('GET', 'ia_actividad_list.php');
    IA_ACTIVIDAD = d.actividad;
  }catch(e){ IA_ACTIVIDAD = []; }
}
// Panel "Credenciales de portales por abogado" (13 nov 2026) -- pedido
// explícito del usuario al investigar por qué un expediente con Tribunal
// Federal bien capturado seguía sin que el robot bajara nada: no había
// forma de que el Administrador viera, sin preguntarle a cada abogado uno
// por uno, quién SÍ tiene guardada su cuenta de cada portal (PJF/Buzón
// CDMX/correo Edomex) en "Mi cuenta" -- sin esa cuenta, el robot
// correspondiente no tiene con qué entrar a revisar NINGUNO de los
// expedientes de ese abogado, aunque el Tribunal/número estén perfectos.
// Panel "Conversaciones del bot a revisar" (14 nov 2026) -- lo que
// cron_revisar_conversaciones_bot.php marcó con algún error al comparar
// las respuestas del bot de WhatsApp contra la LFT oficial y los criterios
// del despacho. Nunca corrige nada solo: el Administrador abre la
// conversación y decide.
let BOT_REVISIONES = [];
let BOT_REVISIONES_ULTIMA = null;
async function loadBotRevisiones(){
  try{
    const d = await api('GET', 'bot_revisiones_list.php');
    BOT_REVISIONES = d.revisiones || [];
    BOT_REVISIONES_ULTIMA = d.ultima || null;
  }catch(e){ BOT_REVISIONES = []; BOT_REVISIONES_ULTIMA = null; }
}
function botRevisionesHTML(){
  const grav = {alta:['crit','Grave'], media:['warn','Media'], baja:['ok','Menor']};
  const u = BOT_REVISIONES_ULTIMA;
  const ultimaTxt = (u && u.fecha)
    ? `Última revisión: ${fmtDate(u.fecha)} -- ${u.total} conversación(es) revisada(s), ${u.con_problema||0} con algo que revisar.`
    : 'Todavía no corre la primera revisión automática.';
  return `
  <div class="panel"><div class="panel-body" style="padding:18px 24px;">
    <div style="font-family:var(--serif); font-weight:700; font-size:15px; color:var(--ink); margin-bottom:8px;">Conversaciones del bot a revisar${BOT_REVISIONES.length ? ` <span class="badge crit">${BOT_REVISIONES.length}</span>` : ''}</div>
    <div class="notice" style="margin-bottom:14px;">Cada madrugada una IA revisora lee las conversaciones del día anterior y compara lo que contestó el bot contra el texto oficial de la LFT y los criterios del despacho. Aquí solo aparece lo que marcó con algún error; nunca le escribe nada al cliente. ${escapeHTML(ultimaTxt)}</div>
    ${BOT_REVISIONES.length ? BOT_REVISIONES.map(r=>{
      const g = grav[r.gravedad] || grav.media;
      return `<div style="border:1px solid var(--line); border-radius:10px; padding:12px 14px; margin-bottom:10px;">
        <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin-bottom:6px;">
          <span class="badge ${g[0]}">${g[1]}</span>
          <strong style="font-size:13px;">${escapeHTML(r.prospecto_nombre || r.telefono)}</strong>
          <span style="font-size:12px; color:var(--gray);">${r.prospecto_nombre ? escapeHTML(r.telefono) + ' · ' : ''}${fmtDate(r.fecha)}</span>
        </div>
        ${r.resumen ? `<div style="font-size:13px; margin-bottom:6px;">${escapeHTML(r.resumen)}</div>` : ''}
        <ul style="margin:0 0 10px 18px; padding:0; font-size:12.5px;">
          ${(r.hallazgos||[]).map(h=>`<li style="margin-bottom:6px;">
            ${h.tipo==='venta' ? `<span class="badge warn" style="margin-bottom:3px; display:inline-block;">💰 Venta perdida</span>` : ''}
            ${h.cita ? `<div style="color:var(--gray);">Bot: “${escapeHTML(h.cita)}”</div>` : ''}
            <div><strong>Problema:</strong> ${escapeHTML(h.problema||'')}</div>
            ${h.correccion ? `<div><strong>Debió decir:</strong> ${escapeHTML(h.correccion)}</div>` : ''}
          </li>`).join('')}
        </ul>
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <button class="btn" data-bot-revision-abrir="${escapeHTML(r.telefono)}" style="padding:6px 12px; font-size:12px;">Ver conversación</button>
          <button class="btn secondary" data-bot-revision-resolver="${r.id}" data-estado="atendida" style="padding:6px 12px; font-size:12px;">Ya lo atendí</button>
          <button class="btn secondary" data-bot-revision-resolver="${r.id}" data-estado="descartada" style="padding:6px 12px; font-size:12px;">No es error</button>
        </div>
      </div>`;
    }).join('') : '<div class="empty">Sin conversaciones pendientes de revisar.</div>'}
  </div></div>`;
}
let CREDENCIALES_PORTALES = [];
async function loadCredencialesPortales(){
  try{
    const d = await api('GET', 'credenciales_portales_listar.php');
    CREDENCIALES_PORTALES = d.usuarios;
  }catch(e){ CREDENCIALES_PORTALES = []; }
}
// Panel "Robots de monitoreo" (20 nov 2026) -- pedido explícito del
// usuario tras descubrir a mano, con el Programador de tareas de Windows,
// que 3 de los 5 robots llevaban sin correr por un archivo lanzador
// faltante y nadie lo notó: "podemos poner algo en el sistema que nos
// avise cuando fue la última vez que corrieron los robots". Cada robot
// avisa solo al terminar (api/robot_heartbeat.php); este panel solo
// muestra lo que ya quedó guardado -- el cron diario
// (api/cron_verificar_robots.php) es el que de verdad avisa por push si
// alguno se atrasa, sin que nadie tenga que entrar a revisar esto.
let ROBOTS_HEARTBEATS = [];
async function loadRobotsHeartbeats(){
  try{
    const d = await api('GET', 'robot_heartbeats_list.php');
    ROBOTS_HEARTBEATS = d.data;
  }catch(e){ ROBOTS_HEARTBEATS = []; }
}
// Se abrió el sistema desde el push de una pregunta nueva (ver
// cron_generar_preguntas_supervisor.php) -- lleva a "Preguntas al
// abogado" y marca cuál enfocar; bindViewBody() hace el scroll/foco real
// una vez que esa vista ya tiene el HTML en el DOM.
async function abrirPreguntaDesdeNotificacion(preguntaId){
  if(!CURRENT_USER || CURRENT_USER.role === 'cliente') return;
  if(!SUPERVISOR_PREGUNTAS.length) await loadSupervisorPreguntas();
  PREGUNTA_ENFOCAR = parseInt(preguntaId, 10) || null;
  VIEW = 'preguntas_abogado';
  render();
}
function supervisorPreguntasPendientesCount(){ return SUPERVISOR_PREGUNTAS.filter(p=>p.estado==='pendiente').length; }
// Badge de "Preguntas al abogado" (12 nov 2026): se amplió para sumar
// también las irregularidades detectadas -- antes solo contaba preguntas
// del supervisor, las sugerencias de Google Calendar ya listadas en
// GOOGLE_CALENDARIO_SUGERENCIAS (siempre pendientes, el endpoint solo trae
// esas) se quedaban sin reflejarse en el badge.
function preguntasAbogadoBadgeCount(){ return supervisorPreguntasPendientesCount() + GOOGLE_CALENDARIO_SUGERENCIAS.length + IRREGULARIDADES.length; }
function supervisorPreguntaCardHTML(p){
  return `
      <div class="aviso-card" data-supervisor-pregunta-id="${p.id}">
        <div class="aviso-head">
          <div data-id="${p.expediente_id}" data-tab="etapas" style="cursor:pointer;">
            <div class="aviso-caso">${escapeHTML(p.expediente_actor)} <span style="color:var(--gray); font-weight:400;">vs</span> ${escapeHTML(truncate(p.expediente_demandado||'—',30))} ${p.expediente_exp? `&middot; Exp. ${escapeHTML(p.expediente_exp)}`:''}</div>
            <div class="aviso-fuente">Sobre: ${escapeHTML(etapaLabelPorKey(p.etapa_key))}</div>
          </div>
        </div>
        <div class="aviso-resumen">${escapeHTML(p.pregunta)}</div>
        <div class="field" style="margin-top:10px;">
          <textarea class="supervisor-respuesta-input" id="sup-respuesta-${p.id}" placeholder="Escribe tu respuesta aquí, o dale a 'Dictar' y habla..." style="min-height:50px;"></textarea>
          ${dictadoBotonHTML('sup-respuesta-' + p.id)}
        </div>
        <div class="field" style="margin-top:6px;">
          <label style="font-size:11.5px; color:var(--gray); display:block; margin-bottom:4px;">Adjuntar foto o documento (opcional — ej. cédula de notificación, constancia):</label>
          <input type="file" class="supervisor-respuesta-archivo" accept=".pdf,.jpg,.jpeg,.png">
        </div>
        <div class="aviso-actions">
          <button class="btn" data-supervisor-responder="${p.id}" style="padding:6px 12px; font-size:11.5px;">Responder</button>
        </div>
      </div>`;
}

const AMBITO_INHABIL_LABEL = {
  federal: 'Federal (Art. 74 LFT)',
  cdmx: 'Tribunales locales — CDMX',
  edomex: 'Tribunales locales — Estado de México',
  todos: 'Todos los ámbitos',
  asesorias: 'Solo asesorías (no cuenta para plazos)',
};

let DOCUMENTOS_ACTIVOS = []; // documentos del expediente actualmente abierto en el modal
let DOCUMENTOS_SUBTAB = 'juicio'; // 'juicio' | 'amparo' -- separa la tabla de Documentos en dos, ver documentosDelSubtab()
let CAMARA_STREAM = null; // MediaStream activo del visor de cámara (pestaña Documentos), o null si está cerrado
let FOTOS_CAPTURADAS = []; // {blob, url, width, height} tomadas con la cámara, pendientes de armar el PDF
// Foto recién tomada, en pantalla de recorte antes de agregarse a FOTOS_CAPTURADAS:
// {canvas, dataURL, scale, dispW, dispH, rect:{x,y,w,h}, origen, nombreOriginal} — rect en px de
// pantalla (coordenadas del recuadro mostrado); origen es 'camara', 'archivo' (una sola imagen
// elegida del disco, se sube directo al confirmar) o 'archivo_multi' (varias imágenes elegidas
// juntas, se van juntando en FOTOS_CAPTURADAS para armar un solo PDF al terminar la cola).
let CROP_PENDING = null;
// Archivos de imagen todavía pendientes de pasar por el visor de recorte,
// cuando se eligieron varios de una vez desde "Archivo" (no cámara).
let ARCHIVO_CROP_QUEUE = [];
let PLANTILLAS_LIB = []; // biblioteca de plantillas .docx adicionales a la demanda

async function loadPlantillasLib(){
  try{
    const d = await api('GET', 'plantillas_list.php');
    PLANTILLAS_LIB = d.plantillas;
  }catch(e){ PLANTILLAS_LIB = []; }
}

// ---------------------------------------------------------------
// Sincronización de un solo sentido con Google Calendar: TODO lo que
// buildAgendaEntries() arma para Agenda general (audiencias, pagos,
// prescripción, amparo, pendientes manuales, posibles atrasos y
// sugerencias de IA) se empuja como eventos de todo el día al calendario
// de Google del socio conectado -- pedido explícito del usuario (12 nov
// 2026): "todo lo que esta en nuestra agenda general se vaya a google
// calendar". Nunca al revés — un cambio hecho directo en Google Calendar
// no se refleja aquí. Ver api/google_*.php.
// ---------------------------------------------------------------
let GOOGLE_STATUS = {conectado:false, email:null};
// 'accion_ia' ("Sugerido por IA") se quitó de aquí el 26 nov 2026, pedido
// explícito del usuario ("que no mande a google calendar las sugerencias
// porque ese puede ser un generador de problemas"): es una sugerencia de
// urgencia calculada por la IA, no un compromiso real del abogado -- verla
// mezclada con audiencias/pagos de verdad en su calendario podía
// confundirse con algo agendado. El candado nuevo en
// google_listar_eventos() (marca `generado_por_sistema`) ya evita que
// cualquier tipo sincronizado se vuelva a leer como si fuera un evento
// real del abogado, pero igual se quita esta del envío -- no hace falta
// mandarla si de por sí nunca debía tratarse como una cita.
const GOOGLE_TIPOS_SINCRONIZABLES = ['audiencia','pago','prescripcion','amparo','pendiente','atraso','vencida'];

async function loadGoogleStatus(){
  try{ GOOGLE_STATUS = await api('GET', 'google_status.php'); }
  catch(e){ GOOGLE_STATUS = {conectado:false, email:null}; }
}

async function googleEventId(usuarioId, e){
  const key = usuarioId + '|' + e.tipo + '|' + e.k.id + '|' + (e.actionIdx!=null ? e.actionIdx : '0');
  const bytes = new TextEncoder().encode(key);
  const hashBuf = await crypto.subtle.digest('SHA-256', bytes);
  const hex = Array.from(new Uint8Array(hashBuf)).map(b=>b.toString(16).padStart(2,'0')).join('');
  return 'ela' + hex.slice(0, 40);
}

async function googleCitaEventId(usuarioId, citaId){
  const key = usuarioId + '|cita_asesoria|' + citaId;
  const bytes = new TextEncoder().encode(key);
  const hashBuf = await crypto.subtle.digest('SHA-256', bytes);
  const hex = Array.from(new Uint8Array(hashBuf)).map(b=>b.toString(16).padStart(2,'0')).join('');
  return 'ela' + hex.slice(0, 40);
}

// Crea o actualiza (si ya existe, 409) un evento con id fijo — así
// resincronizar no crea duplicados, solo actualiza el mismo evento.
async function googlePushEvent(base, headers, id, body){
  let res = await fetch(base, {method:'POST', headers, body: JSON.stringify(Object.assign({id}, body))});
  if(res.status === 409){
    res = await fetch(base + '/' + id, {method:'PATCH', headers, body: JSON.stringify(body)});
  }
  return res.ok;
}

// Sincronización con la cuenta compartida hecha por el servidor (13-dic-2026).
// Manda los eventos en tandas de 20 para no pasar el tiempo de espera del hosting.
async function sincronizarGoogleCompartido(onProgress){
  const entries = buildAgendaEntries().filter(e => GOOGLE_TIPOS_SINCRONIZABLES.includes(e.tipo));
  const eventos = entries.map(e => {
    const conHora = e.tipo==='audiencia' && e.hora;
    return {
      expediente_id: e.k.id,
      tipo: e.tipo,
      idx: e.actionIdx!=null ? e.actionIdx : 0,
      fecha: e.fecha,
      hora: conHora ? String(e.hora).slice(0,5) : '',
      summary: `[${AGENDA_TIPO[e.tipo].label}] ${e.k.actor} vs ${truncate(e.k.demandado,40)}`,
      description: e.label,
    };
  });
  const citas = CITAS.filter(c => c.estado === 'confirmada').map(c => c.id);
  const items = eventos.map(ev => ({ev})).concat(citas.map(id => ({cita:id})));
  const total = items.length;
  let hechos = 0, fallos = 0;
  for(let i = 0; i < items.length || i === 0; i += 20){
    const tanda = items.slice(i, i+20);
    const r = await api('POST', 'google_sync_compartido.php', {
      accion: 'subir', inicio: i === 0,
      eventos: tanda.filter(x=>x.ev).map(x=>x.ev),
      citas: tanda.filter(x=>x.cita!=null).map(x=>x.cita),
    });
    fallos += r.fallos;
    hechos += tanda.length;
    if(onProgress) onProgress(Math.min(hechos,total), total);
    if(!items.length) break;
  }
  const fin = await api('POST', 'google_sync_compartido.php', {accion:'finalizar'});
  return {sincronizados: total, borrados: fin.borrados, fallos};
}

async function sincronizarGoogleCalendar(onProgress){
  // Primero intenta la cuenta de Google COMPARTIDA (la que ya se conectó
  // desde "Equipo" para vigilar los sub-calendarios de audiencias) -- así
  // cada evento se puede mandar al sub-calendario del abogado asignado al
  // caso, en vez de siempre al calendario principal de quien dé clic en
  // "Sincronizar ahora" (12 nov 2026, pedido explícito del usuario: "se
  // debe ir a la agenda del abogado asignado... a la agenda compartida").
  // Si no hay ninguna cuenta compartida configurada todavía, cae de
  // regreso a la cuenta PROPIA de quien tenga la sesión abierta (el
  // comportamiento de siempre, útil si nadie ha configurado Equipo aún).
  // 13-dic-2026 (pedido del Lic.): con cuenta compartida, la llave de Google
  // ya NO llega al navegador. El servidor (google_sync_compartido.php) revisa
  // que cada expediente sea de quien sincroniza, elige el calendario del
  // abogado asignado y manda los eventos. Sin cuenta compartida configurada,
  // sigue el camino de siempre con la cuenta PROPIA de quien tenga la sesión.
  let compartido = false;
  try{ const g = await api('GET', 'google_sync_compartido.php'); compartido = !!(g && g.compartido); }catch(e){}
  if(compartido) return sincronizarGoogleCompartido(onProgress);
  const tok = await api('GET', 'google_access_token.php');
  const accessToken = tok.access_token;
  const tokenCompartido = false;
  const mapaAbogados = {};
  const calendarIdPara = ()=> 'primary';

  const entries = buildAgendaEntries().filter(e => GOOGLE_TIPOS_SINCRONIZABLES.includes(e.tipo));
  // Las asesorías de pago ya confirmadas (pagadas) también se agendan solas
  // en el calendario — con hora exacta, a diferencia de audiencias/pagos/
  // etc. que son de todo el día, porque aquí sí importa la hora exacta de
  // la llamada. Siempre al calendario principal (no están ligadas a un
  // abogado asignado de un expediente).
  const citas = CITAS.filter(c => c.estado === 'confirmada');
  const total = entries.length + citas.length;
  const headers = {'Authorization': 'Bearer ' + accessToken, 'Content-Type': 'application/json'};
  const eventosUrl = (calendarId)=> `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`;
  const idsActuales = []; // [{id, calendarId}]
  const calendariosUsados = new Set(['primary']);
  let fallos = 0;
  let hechos = 0;

  for(const e of entries){
    const id = await googleEventId(CURRENT_USER.id, e);
    const calendarId = calendarIdPara(e.k);
    calendariosUsados.add(calendarId);
    idsActuales.push({id, calendarId});
    // Si la audiencia trae hora capturada, se manda como evento con horario
    // exacto (igual que las citas de asesoría) en vez de todo el día — así
    // Google Calendar también puede avisar de un choque de horario.
    const conHora = e.tipo==='audiencia' && e.hora;
    const body = {
      summary: `[${AGENDA_TIPO[e.tipo].label}] ${e.k.actor} vs ${truncate(e.k.demandado,40)}`,
      description: e.label + '\n\nGenerado automáticamente por el sistema de Expertos Laborales — no lo edites aquí, los cambios no se reflejan de vuelta al sistema.',
      start: conHora ? {dateTime: `${e.fecha}T${e.hora}:00`, timeZone: 'America/Mexico_City'} : {date: e.fecha},
      end: conHora ? {dateTime: `${e.fecha}T${e.hora}:00`, timeZone: 'America/Mexico_City'} : {date: e.fecha},
      // Marca invisible (26 nov 2026, riesgo encontrado mientras se
      // investigaba por qué había fechas inventadas): sin esto,
      // cron_leer_google_calendar.php (que lee TODOS los eventos de los
      // mismos calendarios "vigilados") no tenía forma de distinguir un
      // evento que puso la propia IA aquí de uno real que agendó el
      // abogado -- podía releer su propia sugerencia y "confirmarla" como
      // si viniera de Google Calendar, fabricando una fecha agendada de la
      // nada. google_listar_eventos() ahora descarta cualquier evento que
      // traiga esta marca antes de dárselo a la IA que empareja eventos.
      extendedProperties: {private: {generado_por_sistema: '1'}},
    };
    try{ if(!(await googlePushEvent(eventosUrl(calendarId), headers, id, body))) fallos++; }catch(err){ fallos++; }
    hechos++;
    if(onProgress) onProgress(hechos, total);
  }

  for(const c of citas){
    const id = await googleCitaEventId(CURRENT_USER.id, c.id);
    idsActuales.push({id, calendarId:'primary'});
    const body = {
      summary: `[Asesoría] ${c.nombre_cliente || c.telefono}`,
      description: `Llamada telefónica de la asesoría pagada ($${c.monto.toFixed(0)} MXN). Teléfono: ${c.telefono}.\n\nGenerado automáticamente por el sistema de Expertos Laborales — no lo edites aquí, los cambios no se reflejan de vuelta al sistema.`,
      start: {dateTime: `${c.fecha}T${c.hora_inicio}:00`, timeZone: 'America/Mexico_City'},
      end: {dateTime: `${c.fecha}T${c.hora_fin}:00`, timeZone: 'America/Mexico_City'},
    };
    try{ if(!(await googlePushEvent(eventosUrl('primary'), headers, id, body))) fallos++; }catch(err){ fallos++; }
    hechos++;
    if(onProgress) onProgress(hechos, total);
  }

  // Borra del calendario lo que ya no aplica (pago cobrado, prescripción
  // resuelta, cita cancelada/expirada, etc.) comparando contra lo que se
  // sincronizó la vez anterior. Se prueba en cada calendario tocado en esta
  // corrida -- un evento viejo pudo haberse creado en un calendario distinto
  // al de hoy (ej. el abogado asignado cambió), así que no basta con
  // probar solo el calendario "actual" de ese caso.
  let previos = [];
  try{ const st = await api('GET', 'google_sync_state.php'); previos = st.evento_ids; }catch(e){}
  const idsActualesFlat = idsActuales.map(x=>x.id);
  const obsoletos = previos.filter(id => !idsActualesFlat.includes(id));
  for(const id of obsoletos){
    for(const calendarId of calendariosUsados){
      try{ await fetch(eventosUrl(calendarId) + '/' + id, {method:'DELETE', headers}); }catch(e){}
    }
  }

  await api('POST', 'google_sync_state.php', {evento_ids: idsActualesFlat});
  return {sincronizados: total, borrados: obsoletos.length, fallos};
}

// Sincroniza en segundo plano, sin interrumpir ni avisar, justo después de
// guardar algo que puede mover una fecha de audiencia/pago/prescripción/
// amparo. Si el socio no ha conectado Google Calendar, no hace nada.
function syncGoogleIfConnected(){
  if(!GOOGLE_STATUS.conectado) return;
  sincronizarGoogleCalendar().catch(()=>{});
}

// El ORDEN de las llaves aquí también define el orden de agrupación de la
// tabla "Documentos subidos" (ver MODAL_TAB==='documentos') -- separar
// 'acuerdo' (juicio laboral) de 'acuerdo_amparo' evita que ambos tipos de
// acuerdo queden revueltos y los abogados se confundan de cuál es cuál.
const CATEGORIA_DOCUMENTO_LABEL = {
  constancia_no_conciliacion: 'Constancia de no conciliación',
  demanda: 'Demanda',
  contestacion: 'Contestación',
  pruebas: 'Pruebas',
  actas: 'Actas de audiencia',
  convenio: 'Convenio',
  acuerdo: 'Acuerdo (boletín)',
  acuerdo_amparo: 'Acuerdo (amparo)',
  promocion: 'Promoción (de las partes)',
  datos_cliente: 'Datos del cliente (INE, CURP, IMSS, texto, capturas)',
  otro: 'Otro',
};
const CATEGORIA_DOCUMENTO_ORDEN = Object.keys(CATEGORIA_DOCUMENTO_LABEL);

// Agrupa por categoría (orden de CATEGORIA_DOCUMENTO_ORDEN) y, dentro de
// cada grupo, lo más reciente primero -- sin esto la tabla de Documentos
// solo venía en orden de subida y los acuerdos del juicio quedaban
// revueltos con los del amparo (o con cualquier otra categoría).
function fechaDocumentoTexto(iso){
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso||'');
  return m ? `${parseInt(m[3],10)}/${parseInt(m[2],10)}/${m[1]}` : '—';
}

function documentosAgrupadosPorCategoria(documentos){
  return [...documentos].sort((a,b)=>{
    // (7-dic-2026, decisión del Lic.: "arriba debe quedar lo más reciente") Ya NO se agrupa por categoría:
    // toda la lista por FECHA DEL DOCUMENTO (la del acuerdo),
    // del más nuevo al más viejo; mismo día = número de acuerdo mayor primero; luego el más reciente subido.
    const fa = a.fecha_documento || String(a.creado_en||'').slice(0,10);
    const fb = b.fecha_documento || String(b.creado_en||'').slice(0,10);
    if(fa !== fb) return fa < fb ? 1 : -1;
    if((b.numero_documento||0) !== (a.numero_documento||0)) return (b.numero_documento||0) - (a.numero_documento||0);
    return new Date(b.creado_en) - new Date(a.creado_en);
  });
}

// Separa los documentos del juicio principal de los del amparo en dos
// pestañas aparte dentro de "Documentos" -- pedido del usuario pensando en
// que con el tiempo cada lado va a acumular bastantes documentos y, sin
// esta separación, iban a quedar revueltos en una sola tabla larga.
function documentosDelSubtab(documentos, subtab){
  return documentos.filter(d => (d.categoria === 'acuerdo_amparo') === (subtab === 'amparo'));
}

async function loadDocumentos(expedienteId){
  DOCUMENTOS_SUBTAB = 'juicio';
  try{
    const d = await api('GET', 'documentos_list.php?expediente_id=' + expedienteId);
    DOCUMENTOS_ACTIVOS = d.documentos;
  }catch(e){ DOCUMENTOS_ACTIVOS = []; }
}

const EXTENSIONES_VISUALIZABLES = ['pdf','jpg','jpeg','png'];
function esVisualizableInline(nombreArchivo){
  const ext = (nombreArchivo||'').split('.').pop().toLowerCase();
  return EXTENSIONES_VISUALIZABLES.includes(ext);
}

function fmtBytes(n){
  if(n===null || n===undefined) return "—";
  if(n < 1024) return n + " B";
  if(n < 1024*1024) return (n/1024).toFixed(1) + " KB";
  return (n/(1024*1024)).toFixed(1) + " MB";
}

// ---------------------------------------------------------------
// (6-dic-2026, decisión del Lic.) "Nuevo con IA" / "Llenar datos con IA": se sube la
// demanda, los datos que mandó el cliente (texto copiado de WhatsApp, capturas, fotos,
// INE, CURP, constancia del IMSS) y la IA llena sola los datos vacíos del expediente.
// Si algo no coincide con lo guardado, pregunta en "Preguntas al abogado".
// Cada documento se lee en su propia llamada (expedientes_datos_ia_leer.php) para no
// pasar del tiempo del servidor; lo que no se alcance, el cron lo termina solo.
// ---------------------------------------------------------------
// (6-dic-2026, decisión del Lic.) El administrador elige el socio al crear un expediente.
function elegirSocioParaNuevo(){
  return new Promise(resolve=>{
    const ov = document.createElement('div');
    ov.style.cssText = 'position:fixed; inset:0; background:rgba(0,0,0,.45); z-index:9999; display:flex; align-items:center; justify-content:center; padding:20px;';
    ov.innerHTML = `<div style="background:#fff; border-radius:12px; max-width:420px; width:100%; padding:22px 24px; box-shadow:0 10px 40px rgba(0,0,0,.25);">
      <div style="font-family:var(--serif); font-weight:700; font-size:17px; color:var(--ink); margin-bottom:10px;">Nuevo expediente</div>
      <div class="field" style="margin-bottom:14px;"><label>Socio asignado (obligatorio)</label>
        <select id="nuevoSocioSel" style="width:100%; padding:9px 11px; border:1px solid var(--border); border-radius:8px; background:var(--parchment); font-size:13px;">
          <option value="">— Elige el socio —</option>${EQUIPO.map(u=>`<option value="${u.id}">${escapeHTML(u.name)}</option>`).join('')}
        </select></div>
      <div style="display:flex; gap:8px; justify-content:flex-end;">
        <button class="btn secondary" id="nuevoSocioCancelar">Cancelar</button>
        <button class="btn" id="nuevoSocioOk">Crear expediente</button>
      </div></div>`;
    document.body.appendChild(ov);
    ov.querySelector('#nuevoSocioCancelar').addEventListener('click', ()=>{ ov.remove(); resolve(null); });
    ov.querySelector('#nuevoSocioOk').addEventListener('click', ()=>{
      const v = ov.querySelector('#nuevoSocioSel').value;
      if(!v){ alert('Elige el socio asignado.'); return; }
      ov.remove(); resolve(parseInt(v, 10));
    });
  });
}

function abrirDatosIA(expedienteId){
  const viejo = document.getElementById('datosIAOverlay');
  if(viejo) viejo.remove();
  const ov = document.createElement('div');
  ov.id = 'datosIAOverlay';
  ov.style.cssText = 'position:fixed; inset:0; background:rgba(0,0,0,.45); z-index:9999; display:flex; align-items:flex-start; justify-content:center; overflow-y:auto; padding:30px 12px;';
  const campo = 'width:100%; padding:9px 11px; border:1px solid var(--border); border-radius:8px; background:var(--parchment); font-size:13px; box-sizing:border-box;';
  ov.innerHTML = `
    <div style="background:#fff; border-radius:12px; max-width:620px; width:100%; padding:22px 24px; box-shadow:0 10px 40px rgba(0,0,0,.25);">
      <div style="font-family:var(--serif); font-weight:700; font-size:17px; color:var(--ink); margin-bottom:6px;">🤖 ${expedienteId ? 'Llenar datos con IA' : 'Nuevo expediente con IA'}</div>
      <div style="font-size:12.5px; color:var(--gray); margin-bottom:14px;">Sube lo que tengas (no hace falta todo). La IA solo toma lo que esté escrito, llena lo que esté vacío y nunca cambia un dato ya guardado: si algo no coincide, te pregunta en "Preguntas al abogado". Todo queda guardado en Documentos.</div>
      ${(!expedienteId && CURRENT_USER.role === 'Administrador') ? `<div class="field" style="margin-bottom:14px;"><label>Socio asignado (obligatorio)</label>
        <select id="datosIASocio" style="${campo}"><option value="">— Elige el socio —</option>${EQUIPO.map(u=>`<option value="${u.id}">${escapeHTML(u.name)}</option>`).join('')}</select></div>` : ''}
      <div class="field" style="margin-bottom:14px;"><label>Datos que mandó el cliente por WhatsApp (cópialos en WhatsApp y pégalos aquí; también la relatoría de los hechos)</label>
        <div style="display:flex; gap:8px; flex-wrap:wrap; margin-bottom:6px;">
          <button type="button" class="btn secondary" id="datosIAPegarBtn">📋 Pegar de WhatsApp</button>
          <span id="datosIAPegarAviso" style="font-size:11.5px; color:var(--gray); align-self:center;"></span>
        </div>
        <textarea id="datosIATexto" rows="8" placeholder="Nombre del trabajador: ...&#10;Nombre de la empresa: ...&#10;Fecha de ingreso: ..." style="${campo} font-family:inherit;"></textarea></div>
      <div class="field" style="margin-bottom:12px;"><label>Demanda (PDF, Word o fotos; si viene en varias partes, agrégalas todas)</label>
        <input type="file" id="datosIADemanda" multiple accept=".pdf,.doc,.docx,.jpg,.jpeg,.png" style="display:none;">
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <button type="button" class="btn secondary" id="datosIADemandaBtn">📎 Agregar demanda</button>
        </div>
        <div id="datosIADemandaLista" style="margin-top:6px;"></div></div>
      <div class="field" style="margin-bottom:12px;"><label>Documentos del cliente: INE (frente y vuelta), CURP, constancia de semanas cotizadas del IMSS, recibos, capturas de pantalla, fotos</label>
        <input type="file" id="datosIAArchivos" multiple accept=".pdf,.doc,.docx,.jpg,.jpeg,.png,.txt" style="display:none;">
        <input type="file" id="datosIACamara" accept="image/*" capture="environment" style="display:none;">
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <button type="button" class="btn secondary" id="datosIAArchivosBtn">📎 Agregar documento</button>
          <button type="button" class="btn secondary" id="datosIACamaraBtn">📷 Tomar foto</button>
        </div>
        <div style="font-size:11.5px; color:var(--gray); margin-top:4px;">Puedes agregar uno por uno: cada archivo se suma a la lista.</div>
        <div id="datosIAArchivosLista" style="margin-top:6px;"></div></div>
      <div id="datosIAProgreso" style="font-size:13px; margin-bottom:12px;"></div>
      <div style="display:flex; gap:8px; justify-content:flex-end;">
        <button class="btn secondary" id="datosIACerrar">Cancelar</button>
        <button class="btn" id="datosIAIniciar">${expedienteId ? 'Leer y llenar' : 'Crear expediente y leer'}</button>
      </div>
    </div>`;
  document.body.appendChild(ov);
  const progreso = ov.querySelector('#datosIAProgreso');
  // Cada vez que se elige un archivo se SUMA a la lista (antes, elegir otro reemplazaba al anterior).
  const listas = {demanda: [], archivos: []};
  const pintarLista = (clave, contenedorId)=>{
    const cont = ov.querySelector('#' + contenedorId);
    cont.innerHTML = listas[clave].map((f, i)=>`
      <div style="display:flex; align-items:center; gap:8px; padding:5px 8px; margin-bottom:4px; background:var(--parchment); border-radius:6px; font-size:12.5px;">
        <span style="flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">📄 ${escapeHTML(f.name)} <span style="color:var(--gray);">(${fmtBytes(f.size)})</span></span>
        <button type="button" data-quitar="${clave}" data-i="${i}" style="border:none; background:none; color:var(--red); font-size:15px; cursor:pointer;" title="Quitar">✕</button>
      </div>`).join('');
    cont.querySelectorAll('[data-quitar]').forEach(b=> b.addEventListener('click', ()=>{
      listas[b.dataset.quitar].splice(parseInt(b.dataset.i, 10), 1);
      pintarLista(clave, contenedorId);
    }));
  };
  const agregar = (input, clave, contenedorId)=>{
    input.addEventListener('change', ()=>{
      Array.from(input.files || []).forEach(f=>{
        const nombre = (clave === 'archivos' && /^image\./i.test(f.name)) ? ('Foto ' + new Date().toLocaleTimeString('es-MX').replace(/:/g,'.') + (f.name.match(/\.[a-z0-9]+$/i) || ['.jpg'])[0]) : f.name;
        const archivo = nombre === f.name ? f : new File([f], nombre, {type: f.type});
        if(!listas[clave].some(x=> x.name === archivo.name && x.size === archivo.size)) listas[clave].push(archivo);
      });
      input.value = ''; // para poder volver a elegir
      pintarLista(clave, contenedorId);
    });
  };
  agregar(ov.querySelector('#datosIADemanda'), 'demanda', 'datosIADemandaLista');
  agregar(ov.querySelector('#datosIAArchivos'), 'archivos', 'datosIAArchivosLista');
  agregar(ov.querySelector('#datosIACamara'), 'archivos', 'datosIAArchivosLista');
  ov.querySelector('#datosIAPegarBtn').addEventListener('click', async ()=>{
    const aviso = ov.querySelector('#datosIAPegarAviso');
    const area = ov.querySelector('#datosIATexto');
    try{
      const t = await navigator.clipboard.readText();
      if(!t || !t.trim()){ aviso.textContent = 'No hay texto copiado. Copia el mensaje en WhatsApp y vuelve a intentar.'; return; }
      area.value = area.value.trim() ? (area.value.trim() + '\n\n' + t.trim()) : t.trim();
      aviso.textContent = 'Pegado ✓';
    }catch(e){
      // Algunos celulares no dejan leer el portapapeles: pegar a mano.
      aviso.textContent = 'Tu navegador no dejó pegar con el botón: mantén presionado el recuadro y elige "Pegar".';
      area.focus();
    }
  });
  ov.querySelector('#datosIADemandaBtn').addEventListener('click', ()=> ov.querySelector('#datosIADemanda').click());
  ov.querySelector('#datosIAArchivosBtn').addEventListener('click', ()=> ov.querySelector('#datosIAArchivos').click());
  ov.querySelector('#datosIACamaraBtn').addEventListener('click', ()=> ov.querySelector('#datosIACamara').click());
  const btnIniciar = ov.querySelector('#datosIAIniciar');
  const btnCerrar = ov.querySelector('#datosIACerrar');
  let creadoId = null;
  btnCerrar.addEventListener('click', async ()=>{
    ov.remove();
    if(creadoId){
      await refreshBootstrap();
      MODAL_TAB = 'editar';
      const c = findCase(creadoId);
      renderViewBody();
      if(c) openModal(c);
    }
  });
  btnIniciar.addEventListener('click', async ()=>{
    const demandas = listas.demanda.slice();
    const archivos = listas.archivos.slice();
    const texto = ov.querySelector('#datosIATexto').value.trim();
    if(!demandas.length && !archivos.length && !texto){ alert('Sube la demanda, algún documento o pega los datos del cliente.'); return; }
    const selSocio = ov.querySelector('#datosIASocio');
    if(selSocio && !selSocio.value){ alert('Elige el socio asignado del expediente.'); selSocio.focus(); return; }
    btnIniciar.disabled = true;
    btnCerrar.disabled = true;
    progreso.innerHTML = 'Subiendo documentos <span class="loading-dots"><span></span><span></span><span></span></span>';
    // (12-dic-2026) DonWeb corta subidas de más de ~2 MB (y varios archivos juntos las pasan fácil): aquí solo
    // va el texto y se crea el expediente; cada archivo se manda después, uno por uno y en pedazos de 1 MB,
    // con subirDocumento(). Los de más de 20 MB se avisan antes.
    const muyPesados = demandas.concat(archivos).filter(f=> f.size > DOC_MAX_BYTES);
    if(muyPesados.length){
      progreso.innerHTML = '<span style="color:var(--red);">Pesan más de 20 MB (redúcelos con "Comprimir PDF" o divídelos): ' + muyPesados.map(f=> escapeHTML(f.name) + ' (' + docPesoMB(f.size) + ')').join(', ') + '</span>';
      btnIniciar.disabled = false; btnCerrar.disabled = false;
      return;
    }
    const grandes = demandas.map(f=> ({f, cat:'demanda'})).concat(archivos.map(f=> ({f, cat:'datos_cliente'})));
    const fd = new FormData();
    if(expedienteId) fd.append('id', String(expedienteId));
    if(selSocio) fd.append('abogado_id', selSocio.value);
    if(texto) fd.append('texto', texto);
    fd.append('grandes', String(grandes.length));
    const headers = {};
    if(CSRF_TOKEN) headers['X-CSRF-Token'] = CSRF_TOKEN;
    let subida;
    try{
      const res = await fetch(API_BASE + 'expedientes_datos_ia_subir.php', {method:'POST', credentials:'same-origin', headers, body:fd});
      const json = await res.json().catch(()=>null);
      if(!json || json.ok !== true) throw new Error((json && json.error) ? json.error : ('Error del servidor ('+res.status+'). Si los archivos son muy pesados, súbelos de uno en uno.'));
      subida = json.data;
    }catch(err){
      progreso.innerHTML = `<span style="color:var(--red);">No se pudo subir: ${escapeHTML(err.message)}</span>`;
      btnIniciar.disabled = false; btnCerrar.disabled = false;
      return;
    }
    if(!expedienteId) creadoId = subida.id;
    subida.documentos = subida.documentos || [];
    subida.errores = subida.errores || [];
    for(let k = 0; k < grandes.length; k++){
      const g = grandes[k];
      const etiqueta = 'Subiendo ' + (k + 1) + ' de ' + grandes.length + ': ' + escapeHTML(g.f.name);
      progreso.innerHTML = etiqueta + ' <span class="loading-dots"><span></span><span></span><span></span></span>';
      try{
        const r = await subirDocumento(subida.id, g.f, g.cat, pct=>{
          progreso.innerHTML = etiqueta + ' (' + pct + '%)';
        }, true);
        if(r && r.id) subida.documentos.push({id: r.id, nombre: g.f.name});
      }catch(err){
        subida.errores.push('"' + g.f.name + '": ' + err.message);
      }
    }
    const lineas = [];
    (subida.errores || []).forEach(e=> lineas.push(`<div style="color:var(--red);">✗ ${escapeHTML(e)}</div>`));
    let llenados = [], preguntas = 0, pendientes = 0;
    const docs = subida.documentos || [];
    for(let i = 0; i < docs.length; i++){
      const d = docs[i];
      progreso.innerHTML = lineas.join('') + `Leyendo ${i+1} de ${docs.length}: ${escapeHTML(d.nombre)} <span class="loading-dots"><span></span><span></span><span></span></span>`;
      try{
        const r = await api('POST', 'expedientes_datos_ia_leer.php', {documento_id: d.id});
        if(r.ok){
          llenados = llenados.concat(r.llenados || []);
          preguntas += r.preguntas || 0;
          const nota = r.no_legible ? 'no se pudo leer este formato' : ((r.llenados||[]).length ? (r.llenados.length + ' dato(s)') : 'sin datos nuevos');
          lineas.push(`<div>✓ ${escapeHTML(d.nombre)}: ${nota}</div>`);
        } else {
          pendientes++;
          lineas.push(`<div style="color:var(--gray);">… ${escapeHTML(d.nombre)}: ${escapeHTML(r.mensaje || 'se leerá en unos minutos')}</div>`);
        }
      }catch(err){
        pendientes++;
        lineas.push(`<div style="color:var(--gray);">… ${escapeHTML(d.nombre)}: no se alcanzó a leer ahorita; el sistema lo lee solo en unos minutos.</div>`);
      }
    }
    const unicos = Array.from(new Set(llenados));
    progreso.innerHTML = lineas.join('') + `
      <div style="margin-top:10px; padding:10px 12px; background:var(--parchment); border-radius:8px;">
        <strong>${unicos.length ? 'Datos llenados: ' : 'No se llenó ningún dato nuevo.'}</strong>${unicos.length ? escapeHTML(unicos.join(', ')) : ''}
        ${preguntas ? `<div style="margin-top:6px;">⚠ ${preguntas} dato(s) no coinciden con lo guardado: revísalos en "Preguntas al abogado".</div>` : ''}
        ${pendientes ? `<div style="margin-top:6px;">${pendientes} documento(s) se terminan de leer solos en unos minutos.</div>` : ''}
        <div style="margin-top:6px; color:var(--gray); font-size:12px;">Revisa los datos en "Editar datos". Lo que falte se irá llenando con los documentos que se suban después.</div>
      </div>`;
    btnIniciar.style.display = 'none';
    btnCerrar.disabled = false;
    btnCerrar.textContent = expedienteId ? 'Cerrar' : 'Abrir el expediente';
    if(expedienteId){
      await refreshBootstrap();
      if(ACTIVE_CASE && ACTIVE_CASE.id === expedienteId){ ACTIVE_CASE = findCase(expedienteId); renderModal(); }
      renderViewBody();
    }
  });
}

// (12-dic-2026) El servidor de DonWeb corta con "408 Request Timeout" las subidas de más de ~2 MB,
// así que los archivos de más de 1 MB se mandan en pedazos de 1 MB (api/documentos_upload_pedazo.php)
// y el servidor los junta. Los chicos siguen por documentos_upload.php como siempre.
const DOC_MAX_BYTES = 20 * 1024 * 1024;
const DOC_PEDAZO_BYTES = 1024 * 1024;

function docPesoMB(bytes){ return (bytes / 1048576).toFixed(1) + ' MB'; }

async function docEnviarFormulario(url, fd){
  const opts = {method:'POST', body: fd, credentials:'same-origin', headers:{}};
  if(CSRF_TOKEN) opts.headers['X-CSRF-Token'] = CSRF_TOKEN;
  let res;
  try{
    res = await fetch(API_BASE + url, opts);
  }catch(e){
    throw new Error('No se pudo conectar con el servidor. Revisa tu conexión e intenta de nuevo.');
  }
  let json = null;
  try{ json = await res.json(); }catch(e){ json = null; }
  if(!json){
    if(res.status === 408 || res.status === 413 || res.status === 504){
      throw new Error('El servidor cortó la subida (error ' + res.status + '). Intenta de nuevo.');
    }
    throw new Error('El servidor respondió con un error (' + res.status + '). Intenta de nuevo.');
  }
  if(json.ok !== true) throw new Error(json.error || ('Error del servidor (' + res.status + ').'));
  return json.data;
}

async function subirDocumento(expedienteId, file, categoria, onProgreso, paraIA){
  if(file.size > DOC_MAX_BYTES){
    throw new Error('"' + file.name + '" pesa ' + docPesoMB(file.size) + '; el máximo es 20 MB. Redúcelo con "Comprimir PDF" o divídelo en partes.');
  }
  if(file.size <= DOC_PEDAZO_BYTES && !paraIA){
    const fd = new FormData();
    fd.append('expediente_id', String(expedienteId));
    fd.append('categoria', categoria);
    fd.append('archivo', file);
    const r = await docEnviarFormulario('documentos_upload.php', fd);
    if(onProgreso) onProgreso(100);
    return r;
  }
  const total = Math.ceil(file.size / DOC_PEDAZO_BYTES);
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const subidaId = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  let resultado = null;
  for(let i = 0; i < total; i++){
    const pedazo = file.slice(i * DOC_PEDAZO_BYTES, Math.min(file.size, (i + 1) * DOC_PEDAZO_BYTES));
    let intento = 0;
    for(;;){
      const fd = new FormData();
      fd.append('expediente_id', String(expedienteId));
      fd.append('categoria', categoria);
      fd.append('subida_id', subidaId);
      fd.append('indice', String(i));
      fd.append('total', String(total));
      fd.append('nombre', file.name);
      fd.append('tamano_total', String(file.size));
      if(paraIA) fd.append('para_ia', '1');
      fd.append('pedazo', pedazo, 'pedazo.bin');
      try{
        resultado = await docEnviarFormulario('documentos_upload_pedazo.php', fd);
        break;
      }catch(err){
        intento++;
        if(intento >= 3) throw err;
        await new Promise(r => setTimeout(r, 2000 * intento));
      }
    }
    if(onProgreso) onProgreso(Math.round((i + 1) * 100 / total));
  }
  return resultado;
}

// ---------------------------------------------------------------
// Cámara del celular (pestaña Documentos): visor en vivo para tomar varias
// fotos (actas, pruebas, identificaciones...) y armar un solo PDF que se
// sube automáticamente al expediente, sin pasar por la galería del teléfono.
// ---------------------------------------------------------------
function detenerCamara(){
  if(CAMARA_STREAM){
    CAMARA_STREAM.getTracks().forEach(t=>t.stop());
    CAMARA_STREAM = null;
  }
}
function limpiarFotosCapturadas(){
  FOTOS_CAPTURADAS.forEach(f=>URL.revokeObjectURL(f.url));
  FOTOS_CAPTURADAS = [];
}

// Arma un PDF válido (una foto JPEG por página, a tamaño completo) sin
// depender de ninguna librería externa — cada imagen se incrusta tal cual
// (/Filter /DCTDecode) y el tamaño de página se deriva de sus píxeles
// asumiendo 150 dpi, para que el PDF resultante tenga un tamaño físico
// razonable en vez del típico "página" de metros de ancho.
// Intenta detectar el borde de la hoja dentro de la foto para proponer un
// recorte inicial (el usuario siempre puede ajustarlo a mano después). Es
// una heurística ligera por gradiente de contraste, no un escáner real:
// funciona bien cuando hay buen contraste entre la hoja y el fondo, y
// puede fallar con fondos muy texturizados o poca luz — por eso siempre
// se muestra el recuadro para corregir, nunca se recorta sin confirmar.
// Trabaja en escala de grises reducida para que sea rápido, y devuelve el
// rectángulo ya escalado a las coordenadas reales de la foto.
function detectarBordeHoja(canvas){
  const W = 240;
  const scale = W / canvas.width;
  const H = Math.max(1, Math.round(canvas.height * scale));
  const work = document.createElement('canvas');
  work.width = W; work.height = H;
  const wctx = work.getContext('2d');
  wctx.drawImage(canvas, 0, 0, W, H);
  const data = wctx.getImageData(0, 0, W, H).data;

  const gray = new Float32Array(W * H);
  for(let i = 0; i < W * H; i++){
    gray[i] = 0.299 * data[i*4] + 0.587 * data[i*4+1] + 0.114 * data[i*4+2];
  }

  const mag = new Float32Array(W * H);
  for(let y = 1; y < H - 1; y++){
    for(let x = 1; x < W - 1; x++){
      const i = y * W + x;
      const gx = gray[i-1-W] - gray[i+1-W] + 2*gray[i-1] - 2*gray[i+1] + gray[i-1+W] - gray[i+1+W];
      const gy = gray[i-W-1] + 2*gray[i-W] + gray[i-W+1] - gray[i+W-1] - 2*gray[i+W] - gray[i+W+1];
      mag[i] = Math.sqrt(gx*gx + gy*gy);
    }
  }

  const colEnergy = new Float32Array(W);
  const rowEnergy = new Float32Array(H);
  for(let y = 0; y < H; y++){
    for(let x = 0; x < W; x++){
      const v = mag[y*W + x];
      colEnergy[x] += v;
      rowEnergy[y] += v;
    }
  }

  function findEdge(energy, len, fromStart){
    let max = 0;
    for(let i = 0; i < len; i++) if(energy[i] > max) max = energy[i];
    if(max <= 0) return fromStart ? 0 : len - 1;
    const thresh = max * 0.35;
    const margin = Math.floor(len * 0.35); // nunca recorta más del 35% por lado
    if(fromStart){
      for(let i = 0; i < margin; i++) if(energy[i] > thresh) return Math.max(0, i - 2);
      return 0;
    }
    for(let i = len - 1; i > len - 1 - margin; i--) if(energy[i] > thresh) return Math.min(len - 1, i + 2);
    return len - 1;
  }

  let left = findEdge(colEnergy, W, true);
  let right = findEdge(colEnergy, W, false);
  let top = findEdge(rowEnergy, H, true);
  let bottom = findEdge(rowEnergy, H, false);

  // Recuadro demasiado chico o inválido: usar uno centrado de respaldo en
  // vez de proponer un recorte absurdo.
  if(right - left < W * 0.3 || bottom - top < H * 0.3 || right <= left || bottom <= top){
    left = W * 0.08; right = W * 0.92; top = H * 0.08; bottom = H * 0.92;
  }

  return {
    x: left / scale, y: top / scale,
    w: (right - left) / scale, h: (bottom - top) / scale,
  };
}

// Gira 90° (deg: -90 o 90) la imagen que está en el visor de recorte —
// las fotos de la galería del teléfono a veces llegan de lado o al revés
// (dos giros de 90°). Vuelve a intentar detectar el borde de la hoja sobre
// la imagen ya girada, para no dejar un recuadro con las proporciones del
// encuadre anterior.
function rotarCropPendiente(deg){
  if(!CROP_PENDING) return;
  const src = CROP_PENDING.canvas;
  const rotated = document.createElement('canvas');
  rotated.width = src.height;
  rotated.height = src.width;
  const ctx = rotated.getContext('2d');
  ctx.translate(rotated.width/2, rotated.height/2);
  ctx.rotate(deg * Math.PI/180);
  ctx.drawImage(src, -src.width/2, -src.height/2);

  const rectReal = detectarBordeHoja(rotated);
  const dispW = Math.min(320, rotated.width);
  const scale = dispW / rotated.width;
  const dispH = Math.round(rotated.height * scale);
  CROP_PENDING.canvas = rotated;
  CROP_PENDING.scale = scale;
  CROP_PENDING.dispW = dispW;
  CROP_PENDING.dispH = dispH;
  CROP_PENDING.dataURL = rotated.toDataURL('image/jpeg', 0.9);
  CROP_PENDING.rect = {x: rectReal.x*scale, y: rectReal.y*scale, w: rectReal.w*scale, h: rectReal.h*scale};
  renderModal();
}

function buildPdfFromJpegs(images){
  const DPI = 150;
  const enc = new TextEncoder();
  const chunks = [];
  let offset = 0;
  const offsets = {};
  function write(data){
    const bytes = typeof data === 'string' ? enc.encode(data) : data;
    chunks.push(bytes);
    offset += bytes.length;
  }
  let nextNum = 1;
  const catalogNum = nextNum++;
  const pagesNum = nextNum++;
  const entries = images.map(img => ({img, pageNum: nextNum++, contentNum: nextNum++, imageNum: nextNum++}));

  write('%PDF-1.4\n');

  entries.forEach(e=>{
    const {img, contentNum, imageNum} = e;
    offsets[imageNum] = offset;
    write(`${imageNum} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.bytes.length} >>\nstream\n`);
    write(img.bytes);
    write('\nendstream\nendobj\n');

    const pageW = (img.width / DPI * 72).toFixed(2);
    const pageH = (img.height / DPI * 72).toFixed(2);
    const content = `q\n${pageW} 0 0 ${pageH} 0 0 cm\n/Im${imageNum} Do\nQ`;
    offsets[contentNum] = offset;
    write(`${contentNum} 0 obj\n<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n`);
    e.pageW = pageW; e.pageH = pageH;
  });

  entries.forEach(e=>{
    offsets[e.pageNum] = offset;
    write(`${e.pageNum} 0 obj\n<< /Type /Page /Parent ${pagesNum} 0 R /MediaBox [0 0 ${e.pageW} ${e.pageH}] /Resources << /XObject << /Im${e.imageNum} ${e.imageNum} 0 R >> >> /Contents ${e.contentNum} 0 R >>\nendobj\n`);
  });

  offsets[pagesNum] = offset;
  const kids = entries.map(e=>`${e.pageNum} 0 R`).join(' ');
  write(`${pagesNum} 0 obj\n<< /Type /Pages /Kids [${kids}] /Count ${entries.length} >>\nendobj\n`);

  offsets[catalogNum] = offset;
  write(`${catalogNum} 0 obj\n<< /Type /Catalog /Pages ${pagesNum} 0 R >>\nendobj\n`);

  const maxNum = nextNum - 1;
  const xrefOffset = offset;
  write(`xref\n0 ${maxNum + 1}\n0000000000 65535 f \n`);
  for(let n = 1; n <= maxNum; n++){
    write(String(offsets[n]).padStart(10, '0') + ' 00000 n \n');
  }
  write(`trailer\n<< /Size ${maxNum + 1} /Root ${catalogNum} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`);

  return new Blob(chunks, {type: 'application/pdf'});
}

async function refreshBootstrap(){
  const data = await api('GET', 'expedientes_bootstrap.php');
  CASES_DATA = data.expedientes;
  EQUIPO = data.equipo.map(u => ({id:u.id, name:u.nombre, role:mapRol(u.rol)}));
  if(CURRENT_USER && CURRENT_USER.role === 'Administrador'){
    await loadUsuariosAdmin();
    await loadGoogleCalendariosMapeo();
    await loadIaActividad();
    await loadCredencialesPortales();
    await loadRobotsHeartbeats();
    await loadBotRevisiones();
  }
  await loadDiasInhabiles();
  await loadTerminos();
  await loadAcuerdosDia();
  syncAvisosAbogado(); // en segundo plano, no bloquea la carga
  await loadConfiguracion();
  await loadPlantillasLib();
  await loadGoogleStatus();
  await loadTribunalesCustom();
  await loadAvisosBoletin();
  await loadSupervisorPreguntas();
  await loadGoogleCalendarioSugerencias();
  await loadIrregularidades();
  await loadPjfCredenciales();
  await loadEdomexCorreoCredenciales();
  await loadCdmxBuzonCredenciales();
  if(CURRENT_USER && CURRENT_USER.role !== 'cliente'){
    await loadProspectos();
    await loadDisponibilidad();
    await loadCitas();
    await loadAsesoriasPorMes();
    await loadCursosPorMes();
    await loadDocumentosPorMes();
    await loadMensajesPorDia();
  }
  if(CURRENT_USER && CURRENT_USER.role === 'Administrador'){
    await loadConversaciones();
    await loadResumenesEjecutivos();
  }
}

async function loadProspectos(){
  try{
    const d = await api('GET', 'prospectos_list.php');
    PROSPECTOS = d.prospectos;
  }catch(e){ PROSPECTOS = []; }
}

async function loadDisponibilidad(){
  try{
    const d = await api('GET', 'disponibilidad_list.php');
    DISPONIBILIDAD = d.bloques;
  }catch(e){ DISPONIBILIDAD = []; }
}

async function loadCitas(){
  try{
    const d = await api('GET', 'citas_list.php');
    CITAS = d.citas;
  }catch(e){ CITAS = []; }
}

// Al darle clic a una notificación push (nuevo mensaje/prospecto), en vez
// de dejar al usuario a buscar manualmente quién escribió, se abre
// directo esa conversación — funciona tanto si la pestaña ya estaba
// abierta (mensaje del service worker, ver sw.js) como si se abrió una
// nueva (parámetro ?abrir= en la URL, ver init()).
async function abrirConversacionDesdeNotificacion(telefono){
  if(!CURRENT_USER || CURRENT_USER.role === 'cliente') return;
  await loadProspectos();
  const p = PROSPECTOS.find(x=>x.telefono===telefono);
  if(p){
    VIEW = 'prospectos';
    PROSPECTOS_TAB = p.tipo;
    render();
    await loadProspectoMensajes(p.telefono);
    abrirProspectoModal(p.id);
    if(p.mensaje_nuevo){
      p.mensaje_nuevo = false;
      api('POST', 'prospectos_update.php', {id: p.id, marcar_visto: true}).catch(()=>{});
    }
    return;
  }
  if(CURRENT_USER.role === 'Administrador'){
    await loadConversaciones();
    const c = CONVERSACIONES.find(x=>x.telefono===telefono);
    if(c){
      VIEW = 'conversaciones';
      render();
      if(!WA_EMBUDO) loadWhatsappEmbudo().then(renderViewBody);
      await Promise.all([loadConversacionMensajes(telefono), loadConversacionResumen(telefono)]);
      abrirConversacionModal(telefono);
      return;
    }
  }
  // No se encontró todavía (la notificación llegó antes de que el dato
  // esté listo) — al menos deja al usuario en la vista correcta.
  VIEW = 'prospectos';
  render();
}

async function loadProspectoMensajes(telefono){
  try{
    const d = await api('GET', 'prospectos_mensajes.php?telefono=' + encodeURIComponent(telefono));
    PROSPECTO_MENSAJES = d.mensajes;
  }catch(e){ PROSPECTO_MENSAJES = []; }
}

function prospectosNuevosCount(){ return PROSPECTOS.filter(p=>p.tipo!=='despido' && p.estatus!=='descartado' && (p.estatus==='nuevo' || p.mensaje_nuevo)).length; }

async function loadConversaciones(){
  try{
    const d = await api('GET', 'conversaciones_list.php');
    CONVERSACIONES = d.conversaciones;
    CONVERSACIONES_STATS = d.stats;
  }catch(e){ CONVERSACIONES = []; CONVERSACIONES_STATS = {}; }
}

async function loadResumenesEjecutivos(){
  try{
    const d = await api('GET', 'resumen_ejecutivo.php');
    RESUMENES_EJECUTIVOS = d.resumenes;
  }catch(e){ RESUMENES_EJECUTIVOS = []; }
}

async function loadConversacionMensajes(telefono){
  try{
    const d = await api('GET', 'conversaciones_mensajes.php?telefono=' + encodeURIComponent(telefono));
    CONVERSACION_MENSAJES = d.mensajes;
  }catch(e){ CONVERSACION_MENSAJES = []; }
}

async function loadConversacionResumen(telefono){
  try{
    const d = await api('GET', 'conversaciones_resumen.php?telefono=' + encodeURIComponent(telefono));
    CONVERSACION_RESUMEN = d.resumen;
  }catch(e){ CONVERSACION_RESUMEN = null; }
}

// Vuelve a dibujar un modal (chat de Prospecto o Conversación) sin borrar
// lo que el usuario ya llevaba escrito en la respuesta pendiente — sin
// esto, cada actualización automática (ver pollActualizaciones) le
// borraría el mensaje a medio escribir justo cuando le llega algo nuevo.
function renderizarModalPreservandoInput(inputId, renderFn){
  const inputPrevio = document.getElementById(inputId);
  const valorPrevio = inputPrevio ? inputPrevio.value : '';
  const teniaFoco = !!inputPrevio && document.activeElement === inputPrevio;
  renderFn();
  if(!valorPrevio) return;
  const inputNuevo = document.getElementById(inputId);
  if(!inputNuevo) return;
  inputNuevo.value = valorPrevio;
  if(teniaFoco){
    inputNuevo.focus();
    inputNuevo.setSelectionRange(valorPrevio.length, valorPrevio.length);
  }
}

// Refleja en vivo el número de prospectos pendientes en el menú lateral
// (el mismo dato que ya calcula prospectosNuevosCount()), sin tener que
// redibujar todo el shell — eso resetearía cualquier otra cosa abierta.
function actualizarBadgeProspectosSidebar(){
  const btn = document.querySelector('[data-v="prospectos"]');
  if(!btn) return;
  const n = prospectosNuevosCount();
  let badge = document.getElementById('navBadgeProspectos');
  if(n > 0){
    if(!badge){
      badge = document.createElement('span');
      badge.className = 'nav-badge';
      badge.id = 'navBadgeProspectos';
      btn.appendChild(badge);
    }
    badge.textContent = n;
  } else if(badge){
    badge.remove();
  }
}

// Actualización automática, como WhatsApp Web: revisa cada POLL_MS si hay
// prospectos/conversaciones/mensajes nuevos y los pinta solos, sin que
// alguien tenga que recargar la página. Se detiene solo si no hay sesión
// o la pestaña está en segundo plano (document.hidden) — no tiene caso
// gastar llamadas al servidor si nadie está viendo la pantalla. Cualquier
// error de red se ignora en silencio (no tiene sentido interrumpir con un
// alert() cada 8 segundos si hay un hipo de conexión).
async function pollActualizaciones(){
  if(!CURRENT_USER || CURRENT_USER.role === 'cliente' || document.hidden) return;
  try{
    const prospectosAntes = JSON.stringify(PROSPECTOS);
    await loadProspectos();
    if(VIEW === 'prospectos' && JSON.stringify(PROSPECTOS) !== prospectosAntes){
      const y = window.scrollY;
      renderViewBody();
      window.scrollTo(0, y);
    }
    actualizarBadgeProspectosSidebar();

    if(VIEW === 'conversaciones'){
      const conversacionesAntes = JSON.stringify(CONVERSACIONES);
      await loadConversaciones();
      if(JSON.stringify(CONVERSACIONES) !== conversacionesAntes){
        const y = window.scrollY;
        renderViewBody();
        window.scrollTo(0, y);
      }
    }

    if(PROSPECTO_ABIERTO !== null){
      const p = PROSPECTOS.find(x=>x.id===PROSPECTO_ABIERTO);
      if(p){
        const mensajesAntes = JSON.stringify(PROSPECTO_MENSAJES);
        await loadProspectoMensajes(p.telefono);
        if(JSON.stringify(PROSPECTO_MENSAJES) !== mensajesAntes){
          renderizarModalPreservandoInput('prospectoRespuestaInput', renderProspectoModal);
        }
      }
    }
    if(CONVERSACION_ABIERTA !== null){
      const mensajesAntes = JSON.stringify(CONVERSACION_MENSAJES);
      await loadConversacionMensajes(CONVERSACION_ABIERTA);
      if(JSON.stringify(CONVERSACION_MENSAJES) !== mensajesAntes){
        renderizarModalPreservandoInput('conversacionRespuestaInput', renderConversacionModal);
      }
    }

  }catch(e){ /* silencioso: un hipo de red no debe interrumpir cada 8s */ }
}

function iniciarPolling(){
  if(POLL_TIMER) return;
  POLL_TIMER = setInterval(pollActualizaciones, POLL_MS);
}

function fmtFechaHora(s){
  if(!s) return "—";
  const d = new Date(String(s).replace(' ', 'T'));
  if(isNaN(d.getTime())) return "—";
  return d.toLocaleString('es-MX', {day:'2-digit', month:'short', hour:'2-digit', minute:'2-digit'});
}

async function loadDiasInhabiles(){
  try{
    const d = await api('GET', 'dias_inhabiles_list.php');
    DIAS_INHABILES = d.dias;
    // (11-dic-2026) 'asesorias' = solo bloquea la agenda del bot; nunca cuenta para plazos.
    DIAS_INHABILES_SET = new Set(d.dias.filter(x=>x.ambito!=='asesorias').map(x=>x.fecha));
  }catch(e){ DIAS_INHABILES = []; DIAS_INHABILES_SET = new Set(); }
}

// Tribunales que se han agregado a mano vía "Otro (especificar)" en el
// selector de Tribunal — se suma a TRIBUNALES_LOCALES_MX/TRIBUNALES_FEDERALES_MX
// en el selector. Ver tribunalFieldHTML() y bindTribunalFieldEvents().
let TRIBUNALES_CUSTOM = {};
async function loadTribunalesCustom(){
  try{
    const d = await api('GET', 'tribunales_custom_list.php');
    TRIBUNALES_CUSTOM = d.tribunales || {};
  }catch(e){ TRIBUNALES_CUSTOM = {}; }
}

// Salario mínimo diario vigente, usado para topar la prima de antigüedad
// (art. 162 LFT: tope de 2x salario mínimo). Se guarda en la tabla
// "configuracion" y lo edita el Administrador en "Equipo" — así no hay que
// tocar el código cada vez que la CONASAMI publica un nuevo salario mínimo.
// Salario mínimo general diario (CONASAMI, zona general) de años
// anteriores; el año en curso usa SALARIO_MINIMO_DIARIO (capturado en Equipo).
// Mismos valores que SALARIOS_MINIMOS_HISTORICOS en api/liquidacion_calculadora.php.
const SALARIOS_MINIMOS_HISTORICOS = {2016:73.04, 2017:80.04, 2018:88.36, 2019:102.68, 2020:123.22,
  2021:141.70, 2022:172.87, 2023:207.44, 2024:248.93, 2025:278.80};
function salarioMinimoEnFecha(fecha){
  const anio = parseInt(String(fecha||'').slice(0,4), 10);
  if(!anio || anio >= new Date().getFullYear()) return SALARIO_MINIMO_DIARIO;
  if(SALARIOS_MINIMOS_HISTORICOS[anio]) return SALARIOS_MINIMOS_HISTORICOS[anio];
  return anio < 2016 ? SALARIOS_MINIMOS_HISTORICOS[2016] : SALARIO_MINIMO_DIARIO;
}
let SALARIO_MINIMO_DIARIO = 315.04;
// Zona libre de la frontera norte (lo usa la calculadora del bot vía
// configuracion.salario_minimo_diario_frontera; aquí solo se captura).
let SALARIO_MINIMO_FRONTERA = 440.87; // valor de respaldo (zona general, 2026) si aún no se ha guardado ninguno
// Jornada máxima legal (Art. 61 LFT) por tipo, en horas. Igual que el
// salario mínimo: se guarda en "configuracion" y lo edita el Administrador
// en "Equipo" — así cuando cambie la ley (reducción de jornada prevista a
// partir de 2027) solo hay que actualizar el número aquí, sin tocar código.
let JORNADA_MAXIMA = {diurna: 8, nocturna: 7, mixta: 7.5}; // valores de respaldo (vigentes 2026) si aún no se ha guardado ninguno

// Nombre EXACTO con el que debe subirse la plantilla de Rescisión Art. 51 en
// "Otras plantillas de escritos" -- así el sistema sabe cuándo mostrar la
// selección de prestaciones opcionales antes de generar el documento.
const NOMBRE_PLANTILLA_RESCISION_51 = 'Rescisión Art. 51';

// Prestaciones opcionales de la demanda de Rescisión Art. 51 (letras B en
// adelante -- la "A" es la rescisión misma, siempre presente, fija en la
// plantilla). El abogado marca cuáles aplican a cada caso; las letras se
// recalculan solas según cuáles queden seleccionadas.
const PRESTACIONES_RESCISION_OPCIONES = [
  {key:'indemnizacion', label:'Indemnización constitucional (arts. 50, 51, 52)', checkedPorDefecto:true,
    texto:(tags,k)=> `EL PAGO DE LA INDEMNIZACIÓN, que legalmente corresponda con motivo de la rescisión justificada de la relación laboral, en términos de los artículos 50, 51 y 52 de la Ley Federal del Trabajo.`},
  {key:'veinte_dias', label:'20 días de salario por año laborado (art. 50)', checkedPorDefecto:true,
    texto:(tags,k)=> `EL PAGO DE 20 DÍAS DE SALARIO POR CADA AÑO LABORADO, que legalmente corresponda con motivo de la rescisión justificada de la relación laboral, en términos del artículo 50 de la Ley Federal del Trabajo, tomando como base para ello, el salario integrado con las totalidades de las prestaciones que el demandado se comprometió a pagar a la actora, tal como se expresa en el capítulo de hechos.`},
  {key:'prima_antiguedad', label:'Prima de antigüedad (art. 162, 12 días por año)', checkedPorDefecto:true,
    texto:(tags,k)=> `EL PAGO DE PRIMA DE ANTIGÜEDAD, en términos del artículo 162 de la Ley Federal del Trabajo, consistente en 12 días de salario por cada año de servicios prestados al patrón.`},
  {key:'salarios_devengados', label:'Salarios devengados no cubiertos', checkedPorDefecto:false,
    texto:(tags,k)=> `EL PAGO DE LOS SALARIOS DEVENGADOS, y no cubiertos durante la relación laboral, tomando como base el salario mínimo legal aplicable a cada periodo reclamado, o el salario que resulte acreditado si fuera superior, con la cuantificación correspondiente.`},
  {key:'aguinaldo_completo', label:'Aguinaldo del año anterior (omitido por completo)', checkedPorDefecto:false,
    texto:(tags,k)=>{
      const baj = parseDate(k.fecha_baja);
      const anio = baj ? baj.getFullYear()-1 : '________';
      const dias = k.aguinaldo_dias_pactados > 0 ? k.aguinaldo_dias_pactados : 15;
      return `EL PAGO DE AGUINALDO POR EL AÑO ${anio}, en los términos y condiciones que se precisaran en el correspondiente capítulo de hechos, lo anterior debido a que la demandada omitió hacer el pago, señalando que se pactaron ${dias} días anuales por dicho concepto.`;
    }},
  {key:'aguinaldo_proporcional', label:'Aguinaldo proporcional del año de la baja', checkedPorDefecto:true,
    texto:(tags,k)=>{
      const baj = parseDate(k.fecha_baja);
      const anio = baj ? baj.getFullYear() : '________';
      return `EL PAGO DE AGUINALDO PROPORCIONAL AL AÑO ${anio}, en los términos y condiciones que se precisaran en el correspondiente capítulo de hechos, lo anterior en términos del artículo 87 de la Ley Federal del Trabajo.`;
    }},
  {key:'vacaciones_periodo1', label:'Vacaciones adeudadas, periodo anterior', checkedPorDefecto:false,
    texto:(tags,k)=> `EL PAGO DE VACACIONES ADEUDADAS correspondiente al periodo ${tags.periodo_vacaciones_anterior}, en los términos y condiciones que se precisaran en el correspondiente capítulo de hechos.`},
  {key:'prima_vacacional_periodo1', label:'Prima vacacional, periodo anterior', checkedPorDefecto:false,
    texto:(tags,k)=> `EL PAGO DE PRIMA VACACIONAL correspondiente al periodo ${tags.periodo_vacaciones_anterior}, en los términos y condiciones que se precisaran en el correspondiente capítulo de hechos.`},
  {key:'vacaciones_periodo2', label:'Vacaciones adeudadas, periodo actual', checkedPorDefecto:true,
    texto:(tags,k)=> `EL PAGO DE VACACIONES ADEUDADAS correspondiente al periodo ${tags.periodo_vacaciones_actual}, en los términos y condiciones que se precisaran en el correspondiente capítulo de hechos.`},
  {key:'prima_vacacional_periodo2', label:'Prima vacacional, periodo actual', checkedPorDefecto:true,
    texto:(tags,k)=> `EL PAGO DE PRIMA VACACIONAL correspondiente al periodo ${tags.periodo_vacaciones_actual}, en los términos y condiciones que se precisaran en el correspondiente capítulo de hechos.`},
  {key:'horas_extras', label:'Horas extras (reutiliza el horario capturado en Editar datos)', checkedPorDefecto:false,
    texto:(tags,k)=> `EL PAGO DE HORAS EXTRAS, por todo el tiempo laborado en virtud de que, por necesidades del Servicio, mi jefe inmediato de manera habitual, continua y reiterada, me solicitaba que me quedara a laborar tiempo extraordinario por lo que diariamente laboraba de las ${tags.hora_entrada} a las ${tags.hora_salida}, con una hora para tomar alimentos ${tags.texto_comida}, en tal virtud el suscrito laboraba materialmente ${tags.horas_extra_diarias} horas extras por día, ${tags.dias_laborados} de cada semana, lo que da un total de ${tags.horas_extra_semanales} horas extras semanales.`},
];

const LETRAS_B_EN_ADELANTE = 'BCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');

// Arma el texto final (con letras B, C, D... recalculadas) a partir de las
// claves de PRESTACIONES_RESCISION_OPCIONES que el abogado dejó marcadas.
function construirPrestacionesOpcionalesTexto(k, selKeys){
  const tags = mergeTags(k);
  const seleccionadas = PRESTACIONES_RESCISION_OPCIONES.filter(o => selKeys.includes(o.key));
  return seleccionadas.map((o,i)=> `${LETRAS_B_EN_ADELANTE[i]}) ${o.texto(tags,k)}`).join('\n\n');
}
async function loadConfiguracion(){
  try{
    const d = await api('GET', 'configuracion_get.php');
    const v = parseFloat(d.configuracion && d.configuracion.salario_minimo_diario);
    if(!isNaN(v) && v > 0) SALARIO_MINIMO_DIARIO = v;
    const vfr = parseFloat(d.configuracion && d.configuracion.salario_minimo_diario_frontera);
    if(!isNaN(vfr) && vfr > 0) SALARIO_MINIMO_FRONTERA = vfr;
    const vd = parseFloat(d.configuracion && d.configuracion.jornada_maxima_diurna);
    if(!isNaN(vd) && vd > 0) JORNADA_MAXIMA.diurna = vd;
    const vn = parseFloat(d.configuracion && d.configuracion.jornada_maxima_nocturna);
    if(!isNaN(vn) && vn > 0) JORNADA_MAXIMA.nocturna = vn;
    const vm = parseFloat(d.configuracion && d.configuracion.jornada_maxima_mixta);
    if(!isNaN(vm) && vm > 0) JORNADA_MAXIMA.mixta = vm;
  }catch(e){ /* se conservan los valores de respaldo */ }
}
async function saveConfiguracion(clave, valor){
  await api('POST', 'configuracion_set.php', {clave, valor: String(valor)});
}

async function loadUsuariosAdmin(){
  try{
    const d = await api('GET', 'usuarios_list.php');
    USUARIOS_ADMIN = d.usuarios;
  }catch(e){ USUARIOS_ADMIN = []; }
}

function defaultMeta(){
  return {notas:"", cobro_pendiente:false,
    pagos:[], prestaciones_extra:[], amparo_activo:false, amparo_fecha_notif:"", amparo_tribunal:"", amparo_expediente:"", amparo_notas:"", amparo_presentado:false,
    etapas:{}, pendientes:[], historial:[], concluido_manual:false, notas_bitacora:[],
    convenio_manual:{activo:false, monto:'', fecha_pago:''}};
}
function getMeta(id){
  let kase = CASES_DATA.find(c=>c.id===id);
  if(!kase && CLIENT_CASE && CLIENT_CASE.id===id) kase = CLIENT_CASE;
  const m = Object.assign(defaultMeta(), (kase && kase.meta) || {});
  m.etapas = Object.assign({}, m.etapas);
  m.pendientes = m.pendientes || [];
  m.prestaciones_extra = m.prestaciones_extra || [];
  m.historial = m.historial || [];
  m.notas_bitacora = m.notas_bitacora || [];
  return m;
}

// Un asunto puede estar asignado a dos socios a la vez (se apoyan entre
// ellos en el mismo caso) -- esta devuelve los nombres realmente asignados,
// sin "Sin asignar", para poder filtrar/agrupar por cada uno.
function assignedLawyers(kase){
  return [kase.abogado, kase.abogado_2].filter(Boolean);
}
function assignedLawyer(kase){
  const names = assignedLawyers(kase);
  return names.length ? names.join(' y ') : "Sin asignar";
}

// ---------------------------------------------------------------
// Filtrado por usuario activo
// ---------------------------------------------------------------
function visibleCases(){
  // El servidor ya entrega solo los expedientes visibles para el usuario
  // actual (Administrador ve todos, abogado solo los suyos) — ver
  // api/expedientes_bootstrap.php. Aquí se aplica además la casilla de
  // búsqueda del topbar (siempre visible, en cualquier pantalla) — antes
  // solo se aplicaba dentro de "Expedientes", así que buscar algo en
  // Tablero, Alertas, Cobros, etc. no tenía ningún efecto.
  let list = CASES_DATA;
  if(SEARCH_TERM.trim()){
    const q = SEARCH_TERM.toLowerCase();
    list = list.filter(k =>
      (k.actor||"").toLowerCase().includes(q) ||
      (k.demandado||"").toLowerCase().includes(q) ||
      (k.exp||"").toLowerCase().includes(q) ||
      (k.puesto||"").toLowerCase().includes(q)
    );
  }
  return list;
}
function filteredCases(){
  let list = visibleCases();
  if(FILTER_STATUS !== "todos"){
    if(FILTER_STATUS === "alerta"){
      list = list.filter(k => ["crit","warn"].includes(alertLevel(k)));
    } else if(FILTER_STATUS === "activos"){
      list = list.filter(k => !estaConcluido(k));
    } else if(FILTER_STATUS === "concluidos"){
      list = list.filter(k => estaConcluido(k));
    } else {
      list = list.filter(k => (k.status||"").toLowerCase() === FILTER_STATUS);
    }
  }
  return list;
}

// ---------------------------------------------------------------
// Render: shell
// ---------------------------------------------------------------
const ICONS = {
  tablero:"&#9670;", expedientes:"&#9776;", alertas:"&#9888;", cliente:"&#9997;", equipo:"&#128101;"
};

function render(){
  const root = document.getElementById('root');
  if(!CURRENT_USER){ root.innerHTML = gateHTML(); bindGate(); return; }
  root.innerHTML = shellHTML();
  bindShell();
}

let GATE_MODE = 'login'; // 'login' | 'change_password'
let GATE_ERROR = '';
let PENDING_USER = null; // usuario que inició sesión pero debe cambiar su contraseña antes de continuar

function gateHTML(){
  if(GATE_MODE === 'change_password'){
    return `
    <div class="gate">
      <div class="gate-card">
        <img src="data:image/png;base64,${LOGO_DESPACHO_B64}" alt="Expertos Laborales" style="max-width:220px; height:auto; margin:0 auto 18px auto; display:block;">
        <h1>Crea tu nueva contraseña</h1>
        <p>Es tu primer ingreso, o un administrador reinició tu acceso. Usa la contraseña temporal que te dieron y elige una nueva que solo tú conozcas.</p>
        ${GATE_ERROR? `<div class="gate-error">${escapeHTML(GATE_ERROR)}</div>` : ""}
        <form class="gate-form" id="changePassForm">
          <label>Contraseña temporal</label>
          <input type="password" id="cpCurrent" autocomplete="current-password" required>
          <label>Contraseña nueva (mínimo 8 caracteres)</label>
          <input type="password" id="cpNew1" autocomplete="new-password" required minlength="8">
          <label>Repite la contraseña nueva</label>
          <input type="password" id="cpNew2" autocomplete="new-password" required minlength="8">
          <button type="submit" class="btn">Guardar y entrar</button>
        </form>
      </div>
    </div>`;
  }
  return `
  <div class="gate">
    <div class="gate-card">
      <img src="data:image/png;base64,${LOGO_DESPACHO_B64}" alt="Expertos Laborales" style="max-width:220px; height:auto; margin:0 auto 18px auto; display:block;">
      <p>Gestión de litigios laborales.<br>Ingresa con tu correo y contraseña.</p>
      ${GATE_ERROR? `<div class="gate-error">${escapeHTML(GATE_ERROR)}</div>` : ""}
      <form class="gate-form" id="loginForm">
        <label>Correo</label>
        <input type="email" id="loginEmail" autocomplete="username" required>
        <label>Contraseña</label>
        <input type="password" id="loginPassword" autocomplete="current-password" required>
        <button type="submit" class="btn">Entrar</button>
      </form>
      <div class="mode-toggle"><button id="clientModeBtn" type="button">Acceder como cliente para consultar mi asunto &#8594;</button></div>
    </div>
  </div>`;
}

function bindGate(){
  if(GATE_MODE === 'change_password'){
    document.getElementById('changePassForm').addEventListener('submit', async (e)=>{
      e.preventDefault();
      const current = document.getElementById('cpCurrent').value;
      const n1 = document.getElementById('cpNew1').value;
      const n2 = document.getElementById('cpNew2').value;
      if(n1 !== n2){ GATE_ERROR = 'Las dos contraseñas nuevas no coinciden.'; render(); return; }
      try{
        await api('POST', 'auth_change_password.php', {current_password: current, new_password: n1});
        CURRENT_USER = PENDING_USER; PENDING_USER = null; GATE_ERROR = ''; GATE_MODE = 'login';
        VIEW = "tablero";
        await refreshBootstrap();
        render();
      }catch(err){ GATE_ERROR = err.message; render(); }
    });
    return;
  }
  document.getElementById('loginForm').addEventListener('submit', async (e)=>{
    e.preventDefault();
    const email = document.getElementById('loginEmail').value.trim();
    const password = document.getElementById('loginPassword').value;
    try{
      const data = await api('POST', 'auth_login.php', {email, password});
      CSRF_TOKEN = data.csrf;
      if(data.user.debe_cambiar_password){
        PENDING_USER = {id:data.user.id, name:data.user.nombre, email:data.user.email, role:mapRol(data.user.rol)};
        GATE_MODE = 'change_password'; GATE_ERROR = '';
        render();
        return;
      }
      CURRENT_USER = {id:data.user.id, name:data.user.nombre, email:data.user.email, role:mapRol(data.user.rol)};
      VIEW = "tablero"; GATE_ERROR = '';
      await refreshBootstrap();
      iniciarPolling();
      render();
    }catch(err){ GATE_ERROR = err.message; render(); }
  });
  document.getElementById('clientModeBtn').addEventListener('click', ()=>{
    CURRENT_USER = {id:"__client__", name:"Cliente", role:"cliente"};
    VIEW = "cliente";
    render();
  });
}

// ---------------------------------------------------------------
// Notificaciones push (como WhatsApp) — avisan aunque el sistema esté
// cerrado cuando llega un mensaje nuevo de un prospecto. Ver
// api/push_helpers.php (servidor) y sw.js (qué hace el navegador con el
// aviso). En iPhone solo funcionan si el sistema está "Agregado a pantalla
// de inicio" (instalado como app) — es una limitación de Apple, no del
// sistema.
// ---------------------------------------------------------------
function urlBase64ToUint8Array(base64String){
  const padding = '='.repeat((4 - base64String.length % 4) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for(let i=0;i<rawData.length;i++) outputArray[i] = rawData.charCodeAt(i);
  return outputArray;
}

function conectarPushTestBtn(pushTestBtn){
  pushTestBtn.addEventListener('click', async ()=>{
    pushTestBtn.disabled = true;
    const textoOriginal = pushTestBtn.textContent;
    pushTestBtn.textContent = 'Mandando...';
    try{
      await api('POST', 'push_test.php', {});
      pushTestBtn.textContent = 'Mandada ✓ (revisa tu celular)';
      setTimeout(()=>{ pushTestBtn.textContent = textoOriginal; pushTestBtn.disabled = false; }, 3000);
    }catch(err){
      pushTestBtn.disabled = false;
      pushTestBtn.textContent = textoOriginal;
      alert('No se pudo mandar la prueba: ' + err.message);
    }
  });
}

async function activarNotificacionesPush(){
  if(!('serviceWorker' in navigator) || !('PushManager' in window)){
    // iPhone/iPad: solo hay notificaciones si el sistema está agregado a la
    // pantalla de inicio y se abre desde ese ícono (iOS 16.4+). (4-dic)
    const esIOS = /iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if(esIOS){
      throw new Error('En iPhone las notificaciones solo funcionan si el sistema está instalado como app. Ábrelo en Safari, toca Compartir (el cuadrito con la flecha) → "Agregar a pantalla de inicio", y entra SIEMPRE desde ese ícono. Ahí vuelve a tocar "Activar notificaciones". Se necesita iOS 16.4 o más nuevo.');
    }
    throw new Error('Este navegador no soporta notificaciones push.');
  }
  const permiso = await Notification.requestPermission();
  if(permiso !== 'granted'){
    throw new Error('No diste permiso de notificaciones. Si cambias de opinión, actívalo desde la configuración del navegador para este sitio.');
  }
  const reg = await navigator.serviceWorker.ready;
  const {public_key} = await api('GET', 'push_vapid_public_key.php');
  let sub = await reg.pushManager.getSubscription();
  if(!sub){
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(public_key),
    });
  }
  const json = sub.toJSON();
  await api('POST', 'push_subscribe.php', {endpoint: json.endpoint, keys: json.keys});
}

function shellHTML(){
  if(CURRENT_USER.role === "cliente"){
    return `<div class="app"><div class="main" style="max-width:720px; margin:0 auto; width:100%;">
      ${topBarClientHTML()}
      ${clientPortalHTML()}
    </div></div>`;
  }
  const isAdmin = CURRENT_USER.role === "Administrador";
  return `
  <div class="app">
    <div class="sidebar-backdrop" id="sidebarBackdrop"></div>
    <div class="sidebar" id="sidebar">
      <div class="brand">
        <img src="data:image/png;base64,${LOGO_DESPACHO_B64}" alt="Expertos Laborales" style="max-width:150px; height:auto; margin-bottom:10px;">
      </div>
      <div class="nav">
        <button data-v="tablero" class="${VIEW==='tablero'?'active':''}"><span class="ico">${ICONS.tablero}</span> Tablero</button>
        <button data-v="expedientes" class="${VIEW==='expedientes'?'active':''}"><span class="ico">${ICONS.expedientes}</span> Expedientes</button>
        <button data-v="terminos" class="${VIEW==='terminos'?'active':''}"><span class="ico">&#9200;</span> Términos por desahogar ${terminosUrgentesCount()>0?`<span class="nav-badge">${terminosUrgentesCount()}</span>`:""}</button>
        <button data-v="alertas" class="${VIEW==='alertas'?'active':''}"><span class="ico">${ICONS.alertas}</span> Alertas de prescripción</button>
        <button data-v="preguntas_abogado" class="${VIEW==='preguntas_abogado'?'active':''}"><span class="ico">🧑‍⚖️</span> Preguntas al abogado ${preguntasAbogadoBadgeCount()>0?`<span class="nav-badge">${preguntasAbogadoBadgeCount()}</span>`:""}</button>
        <button data-v="cobros" class="${VIEW==='cobros'?'active':''}"><span class="ico">&#128176;</span> Cobros de convenios</button>
        ${isAdmin ? `<button data-v="negocio" class="${VIEW==='negocio'?'active':''}"><span class="ico">&#128200;</span> Embudo del negocio</button>` : ""}
        ${isAdmin ? `<button data-v="ingresos" class="${VIEW==='ingresos'?'active':''}"><span class="ico">&#128202;</span> Ingresos por periodo</button>` : ""}
        <button data-v="demandados" class="${VIEW==='demandados'?'active':''}"><span class="ico">&#127970;</span> Empresas demandadas</button>
        <button data-v="exito" class="${VIEW==='exito'?'active':''}"><span class="ico">&#127942;</span> Tasa de éxito</button>
        <button data-v="agenda" class="${VIEW==='agenda'?'active':''}"><span class="ico">&#128197;</span> Agenda general ${avisosNuevosCount()>0?`<span class="nav-badge">${avisosNuevosCount()}</span>`:""}</button>
        ${isAdmin ? `<button data-v="prospectos" class="${VIEW==='prospectos'?'active':''}"><span class="ico">&#128172;</span> Prospectos (WhatsApp) ${prospectosNuevosCount()>0?`<span class="nav-badge" id="navBadgeProspectos">${prospectosNuevosCount()}</span>`:""}</button>` : ""}
        ${isAdmin ? `<button data-v="conversaciones" class="${VIEW==='conversaciones'?'active':''}"><span class="ico">&#128269;</span> Conversaciones (WhatsApp)</button>` : ""}
        ${isAdmin ? `<button data-v="resumen_ejecutivo" class="${VIEW==='resumen_ejecutivo'?'active':''}"><span class="ico">&#128202;</span> Resumen ejecutivo (bot)</button>` : ""}
        <button data-v="jurisprudencia" class="${VIEW==='jurisprudencia'?'active':''}"><span class="ico">&#9878;</span> Jurisprudencia</button>
        <div class="section-label">Referencia</div>
        <button data-v="manual" class="${VIEW==='manual'?'active':''}"><span class="ico">&#128218;</span> Manual de uso</button>
        <button data-v="cliente_preview" class="${VIEW==='cliente_preview'?'active':''}"><span class="ico">${ICONS.cliente}</span> Vista de portal cliente</button>
        <button data-v="mi_cuenta" class="${VIEW==='mi_cuenta'?'active':''}"><span class="ico">&#128100;</span> Mi cuenta</button>
        ${isAdmin ? `<button data-v="equipo" class="${VIEW==='equipo'?'active':''}"><span class="ico">${ICONS.equipo}</span> Equipo</button>` : ""}
        ${isAdmin ? `<button data-v="formato_demanda" class="${VIEW==='formato_demanda'?'active':''}"><span class="ico">&#128221;</span> Formato de demanda</button>` : ""}
        ${isAdmin ? `<button data-v="dias_inhabiles" class="${VIEW==='dias_inhabiles'?'active':''}"><span class="ico">&#128198;</span> Días inhábiles</button>` : ""}
      </div>
      <div class="sidebar-foot">
        <div class="user-pill"><div class="dot"></div><span>${escapeHTML(CURRENT_USER.name)}</span></div>
        <button class="switch-user" id="pushNotifBtn" style="margin-bottom:6px;">&#128276; Activar notificaciones</button>
        ${(typeof Notification !== 'undefined' && Notification.permission === 'granted') ? `<button class="switch-user" id="pushTestBtn" style="margin-bottom:6px;">Probar notificación</button>` : ''}
        <button class="switch-user" id="letraGrandeBtn" style="margin-bottom:6px;">${LETRA_GRANDE ? '🔎 Letra grande activada ✓' : '🔎 Letra más grande'}</button>
        <button class="switch-user" id="switchUserBtn">Cambiar de usuario</button>
      </div>
    </div>
    <div class="main">
      ${topBarHTML()}
      <div id="viewBody"></div>
    </div>
  </div>
  <div class="overlay" id="modalOverlay"></div>
  `;
}

// Título y subtítulo de cada vista — única fuente de verdad, usada tanto por
// topBarHTML() (primer render) como por highlightNav() (cuando se cambia de
// vista sin recargar todo el shell). Antes highlightNav() traía su propia
// lista duplicada que solo cubría el título — el subtítulo se quedaba
// pegado en el de la vista anterior cada vez que cambiabas de pantalla.
const VIEW_TITLES = {
  tablero:["Tablero general", "Panorama de todos los asuntos activos y alertas críticas"],
  expedientes:["Expedientes", "Consulta, filtra y administra cada asunto"],
  alertas:["Alertas de prescripción", "Cómputo conforme al Título Décimo de la Ley Federal del Trabajo, según el tipo de cada asunto"],
  cobros:["Cobros de convenios", "Seguimiento de pagos pactados en convenios de conciliación"],
  negocio:["Embudo del negocio", "Live de TikTok → conversaciones de WhatsApp → asesorías pagadas → juicios"],
  ingresos:["Ingresos por periodo", "Cuánto se ha cobrado, agrupado por el periodo que elijas"],
  demandados:["Empresas demandadas", "Qué demandados se repiten, cuánto han pagado y qué tanto negocian"],
  exito:["Tasa de éxito", "Qué tan seguido se resuelven los asuntos a favor del trabajador"],
  manual:["Manual de uso", "Guía paso a paso del sistema"],
  terminos:["Términos por desahogar", "Escritos y audiencias por preparar, del más urgente al menos urgente"],
  agenda:["Agenda general", "Pagos, prescripciones, amparos y actuaciones — todo en una línea de tiempo"],
  prospectos:["Prospectos (WhatsApp)", "Casos de despido, asesorías de pago y despachos interesados en Control de Expedientes, captados por el asistente de IA en WhatsApp"],
  conversaciones:["Conversaciones (WhatsApp)", "Todas las conversaciones del bot, calificaran o no como prospecto — para revisar y perfeccionar sus respuestas"],
  resumen_ejecutivo:["Resumen ejecutivo (bot)", "Temas más comunes, patrones y oportunidades detectadas en las conversaciones de WhatsApp"],
  jurisprudencia:["Jurisprudencia", "Describe los hechos de tu caso y encuentra las tesis de la SCJN que de verdad aplican — la IA responde solo con tesis reales guardadas aquí, nunca inventadas"],
  formato_demanda:["Formato de demanda", "Plantilla de demanda y biblioteca de otras plantillas de escritos"],
  cliente_preview:["Vista previa del portal de cliente", "Así es como un cliente vería el estado de su asunto"],
  equipo:["Equipo del despacho", "Socios asignados y asuntos a cargo"],
  dias_inhabiles:["Días inhábiles", "Calendario usado para calcular automáticamente los vencimientos de términos en todo el sistema"],
  mi_cuenta:["Mi cuenta", "Datos personales para el funcionamiento del sistema"],
  preguntas_abogado:["Preguntas al abogado", "El supervisor de IA pregunta lo justo y necesario cuando detecta un posible atraso — contesta con texto o adjuntando una foto/documento para que la IA llene sola la etapa si confirma una fecha"]
};

function topBarHTML(){
  const [t,s] = VIEW_TITLES[VIEW] || ["",""];
  return `
  <div class="topbar">
    <button class="mobile-menu-btn" id="mobileMenuBtn">&#9776;</button>
    <div style="flex:1; min-width:0;"><h2>${t}</h2><div class="sub">${s}</div></div>
    <div class="search-box"><span>&#128269;</span><input id="searchInput" placeholder="Buscar por actor, demandado, expediente..." value="${escapeHTML(SEARCH_TERM)}"></div>
  </div>`;
}

function topBarClientHTML(){
  return `<div class="topbar" style="justify-content:center; margin-top:20px;">
    <div style="text-align:center;">
      <div style="display:inline-block; background:linear-gradient(160deg, var(--ink) 0%, var(--ink-2) 100%); border-radius:14px; padding:18px 28px;">
        <img src="data:image/png;base64,${LOGO_DESPACHO_B64}" alt="Expertos Laborales" style="max-width:200px; height:auto; display:block;">
      </div>
      <div class="sub" style="margin-top:10px;">Consulta el estado de tu asunto laboral</div>
    </div>
  </div>`;
}

function bindShell(){
  const sidebarEl = document.getElementById('sidebar');
  const backdropEl = document.getElementById('sidebarBackdrop');
  function closeMobileMenu(){
    if(sidebarEl) sidebarEl.classList.remove('open');
    if(backdropEl) backdropEl.classList.remove('open');
  }
  const menuBtn = document.getElementById('mobileMenuBtn');
  if(menuBtn) menuBtn.addEventListener('click', ()=>{
    if(sidebarEl) sidebarEl.classList.toggle('open');
    if(backdropEl) backdropEl.classList.toggle('open');
  });
  if(backdropEl) backdropEl.addEventListener('click', closeMobileMenu);
  document.querySelectorAll('.nav button[data-v]').forEach(b=>{
    b.addEventListener('click', ()=>{
      VIEW = b.dataset.v; renderViewBody(); highlightNav(); closeMobileMenu();
      if(VIEW==='conversaciones' && !WA_EMBUDO) loadWhatsappEmbudo().then(renderViewBody);
      if(VIEW==='negocio' && !NEGOCIO && !NEGOCIO_CARGANDO) loadNegocioEmbudo().then(renderViewBody);
    });
  });
  const pushNotifBtn = document.getElementById('pushNotifBtn');
  if(pushNotifBtn){
    if(typeof Notification !== 'undefined' && Notification.permission === 'granted'){
      pushNotifBtn.textContent = '🔔 Notificaciones activadas ✓';
    }
    pushNotifBtn.addEventListener('click', async ()=>{
      pushNotifBtn.disabled = true;
      const textoOriginal = pushNotifBtn.textContent;
      pushNotifBtn.textContent = 'Activando...';
      try{
        await activarNotificacionesPush();
        pushNotifBtn.textContent = '🔔 Notificaciones activadas ✓';
        pushNotifBtn.disabled = true;
        // Mostrar "Probar notificación" de inmediato, sin volver a abrir (4-dic).
        if(!document.getElementById('pushTestBtn')){
          const b = document.createElement('button');
          b.className = 'switch-user'; b.id = 'pushTestBtn'; b.style.marginBottom = '6px';
          b.textContent = 'Probar notificación';
          pushNotifBtn.insertAdjacentElement('afterend', b);
          conectarPushTestBtn(b);
        }
      }catch(err){
        pushNotifBtn.disabled = false;
        pushNotifBtn.textContent = textoOriginal;
        alert('No se pudieron activar las notificaciones: ' + err.message);
      }
    });
  }
  const letraGrandeBtn = document.getElementById('letraGrandeBtn');
  if(letraGrandeBtn){
    letraGrandeBtn.addEventListener('click', ()=>{
      LETRA_GRANDE = !LETRA_GRANDE;
      try{ localStorage.setItem('letraGrande', LETRA_GRANDE ? '1' : '0'); }catch(e){}
      aplicarLetraGrande();
      letraGrandeBtn.textContent = LETRA_GRANDE ? '🔎 Letra grande activada ✓' : '🔎 Letra más grande';
    });
  }
  const pushTestBtn = document.getElementById('pushTestBtn');
  if(pushTestBtn) conectarPushTestBtn(pushTestBtn);
  const su = document.getElementById('switchUserBtn');
  if(su) su.addEventListener('click', async ()=>{
    if(CURRENT_USER && CURRENT_USER.role !== 'cliente'){
      try{ await api('POST', 'auth_logout.php'); }catch(e){}
    }
    CURRENT_USER = null; CSRF_TOKEN = null; CASES_DATA = []; GATE_MODE = 'login'; GATE_ERROR = '';
    render();
  });
  const si = document.getElementById('searchInput');
  if(si) si.addEventListener('input', (e)=>{ SEARCH_TERM = e.target.value; renderViewBody(); });
  if(CURRENT_USER.role === "cliente"){ bindClientPortal(); return; }
  renderViewBody();
}

function highlightNav(){
  document.querySelectorAll('.nav button[data-v]').forEach(b=>{
    b.classList.toggle('active', b.dataset.v === VIEW);
  });
  const [t,s] = VIEW_TITLES[VIEW] || ["",""];
  const h2 = document.querySelector('.topbar h2');
  const sub = document.querySelector('.topbar .sub');
  if(h2) h2.textContent = t;
  if(sub) sub.textContent = s;
}

// ---------------------------------------------------------------
// Vista: Tablero
// ---------------------------------------------------------------
function renderViewBody(){
  const el = document.getElementById('viewBody');
  if(!el) return;
  cerrarCalPopover(); // el popover del calendario vive fuera de #viewBody -- se limpia en cada render para no dejarlo flotando con datos viejos
  if(VIEW==='tablero') el.innerHTML = tableroHTML();
  else if(VIEW==='expedientes') el.innerHTML = expedientesHTML();
  else if(VIEW==='alertas') el.innerHTML = alertasHTML();
  else if(VIEW==='cobros') el.innerHTML = cobrosHTML();
  else if(VIEW==='ingresos') el.innerHTML = ingresosHTML();
  else if(VIEW==='negocio') el.innerHTML = (CURRENT_USER.role === 'Administrador') ? negocioEmbudoHTML() : '';
  else if(VIEW==='demandados') el.innerHTML = demandadosHTML();
  else if(VIEW==='exito') el.innerHTML = tasaExitoHTML();
  else if(VIEW==='manual') el.innerHTML = manualHTML();
  else if(VIEW==='agenda') el.innerHTML = agendaHTML();
  else if(VIEW==='terminos') el.innerHTML = terminosHTML();
  else if(VIEW==='prospectos') el.innerHTML = prospectosHTML();
  else if(VIEW==='conversaciones') el.innerHTML = conversacionesHTML();
  else if(VIEW==='resumen_ejecutivo') el.innerHTML = resumenEjecutivoHTML();
  else if(VIEW==='jurisprudencia') el.innerHTML = jurisprudenciaHTML();
  else if(VIEW==='formato_demanda') el.innerHTML = formatoDemandaHTML();
  else if(VIEW==='cliente_preview') el.innerHTML = clientePreviewHTML();
  else if(VIEW==='equipo') el.innerHTML = equipoHTML();
  else if(VIEW==='dias_inhabiles') el.innerHTML = diasInhabilesHTML();
  else if(VIEW==='mi_cuenta') el.innerHTML = miCuentaHTML();
  else if(VIEW==='preguntas_abogado') el.innerHTML = preguntasAbogadoHTML();
  bindViewBody();
}

function ringSVG(daysLeft, level, size=44){
  const totalRef = 60;
  const pct = Math.max(0, Math.min(1, daysLeft/totalRef));
  const r = (size-6)/2, c = 2*Math.PI*r;
  const colors = {crit:'var(--red)', warn:'var(--amber)', ok:'var(--green)', closed:'#c9c2ab', unknown:'#c9c2ab'};
  const offset = c * (1-pct);
  return `<div class="ring" style="width:${size}px;height:${size}px;">
    <svg width="${size}" height="${size}"><circle class="bg" cx="${size/2}" cy="${size/2}" r="${r}" fill="none" stroke-width="4"/>
    <circle class="val" cx="${size/2}" cy="${size/2}" r="${r}" fill="none" stroke="${colors[level]}" stroke-width="4"
      stroke-dasharray="${c}" stroke-dashoffset="${offset}"/></svg>
    <div class="days" style="color:${colors[level]}">${level==='closed'?'&#10003;':daysLeft}</div>
  </div>`;
}

// Resumen de convenios: solo cuenta asuntos donde la nota menciona explícitamente
// un "convenio" (excluye ofertas rechazadas y otras cifras sueltas), sin duplicados.
function convenioSummary(){
  const list = visibleCases().filter(tieneConvenio);
  let total = 0, cobrado = 0, pendiente = 0;
  list.forEach(k=>{
    const totalCaso = montoConvenio(k) || 0;
    total += totalCaso;
    const stage = caseStage(k);
    const meta = getMeta(k.id);
    const ledger = (meta.pagos||[]).filter(p=>p.monto && !isNaN(parseFloat(p.monto)));
    if(ledger.length){
      // el abogado capturó montos por parcialidad: usar esas cifras exactas
      ledger.forEach(p=>{
        const m = parseFloat(p.monto);
        if(p.cobrado) cobrado += m; else pendiente += m;
      });
    } else if(stage === 'pagado'){
      cobrado += totalCaso;
    } else {
      pendiente += totalCaso;
    }
  });
  return {list, total, cobrado, pendiente};
}

function statCards(){
  const list = visibleCases();
  const open = list.filter(k=>!isCaseClosed(k.status));
  const relevantes = open.filter(isPrescripcionRelevant);
  const crit = relevantes.filter(k=>alertLevel(k)==='crit');
  const warn = relevantes.filter(k=>alertLevel(k)==='warn');
  return `
  <div class="stat-grid" style="grid-template-columns:repeat(3,1fr);">
    <div class="stat-card"><div class="bar"></div><div class="num">${open.length}</div><div class="label">Asuntos activos</div></div>
    <div class="stat-card crit"><div class="bar"></div><div class="num">${crit.length}</div><div class="label">Prescripción crítica (&le;10 días)</div></div>
    <div class="stat-card warn"><div class="bar"></div><div class="num">${warn.length}</div><div class="label">Próximos a vencer (11-30 días)</div></div>
  </div>`;
}

function tableroHTML(){
  const list = visibleCases().filter(isPrescripcionRelevant);
  const withAlert = list.map(k=>({k, p: computePrescripcion(k), lvl: alertLevel(k)}))
    .filter(x=>x.p)
    .sort((a,b)=> a.p.daysLeft - b.p.daysLeft)
    .slice(0,8);

  const recientes = [...visibleCases()].sort((a,b)=> (parseDate(b.fecha_baja)||0) - (parseDate(a.fecha_baja)||0)).slice(0,6);
  const conv = convenioSummary();
  const convPendientes = conv.list.filter(k=>caseStage(k)!=='pagado').slice(0,6);
  const estancados = visibleCases().map(k=>({k, est:estancadoInfo(k)})).filter(x=>x.est);
  const detenidos = visibleCases().map(k=>({k, det:juicioDetenido(k)})).filter(x=>x.det);

  return `
  ${acuerdosDiaPanelHTML()}
  ${terminosPanelTableroHTML()}
  ${CURRENT_USER.role==='Administrador' ? resumenSemanalHTML() : ''}
  <div style="display:flex; justify-content:flex-end; margin-bottom:14px;">
    <button class="btn secondary" id="reporteEjecutivoBtn">📄 Generar reporte ejecutivo (PDF)</button>
  </div>
  ${statCards()}
  ${detenidos.length ? `
  <div class="panel">
    <div class="panel-head"><h3>&#8987; Asuntos activos sin movimiento en 30+ días</h3><span class="count">${detenidos.length}</span></div>
    <div class="panel-body">
      ${detenidos.map(x=>`
        <div class="alert-row" data-id="${x.k.id}">
          <div class="alert-info">
            <div class="name">${escapeHTML(x.k.actor)} <span style="color:var(--gray); font-weight:400;">vs</span> ${escapeHTML(truncate(x.k.demandado,36))}</div>
            <div class="meta">Última actividad registrada: ${fmtDate(x.det.ultima)} — ${x.det.dias} día(s) sin movimiento</div>
          </div>
          <span class="badge warn">Revisar</span>
        </div>`).join("")}
    </div>
  </div>` : ""}
  ${estancados.length ? `
  <div class="panel">
    <div class="panel-head"><h3>&#9888; Casos que podrían estar atorados</h3><span class="count">${estancados.length}</span></div>
    <div class="panel-body">
      ${estancados.map(x=>`
        <div class="alert-row" data-id="${x.k.id}">
          <div class="alert-info">
            <div class="name">${escapeHTML(x.k.actor)} <span style="color:var(--gray); font-weight:400;">vs</span> ${escapeHTML(truncate(x.k.demandado,36))}</div>
            <div class="meta">Se esperaba "${escapeHTML(x.est.siguiente)}" desde el ${fmtDate(dateToISO(x.est.expected))} — ${x.est.diasAtraso} día(s) sin registrarse</div>
          </div>
          <span class="badge crit">Revisar</span>
        </div>`).join("")}
    </div>
  </div>` : ""}
  <div class="panel">
    <div class="panel-head"><h3>Prioridad de prescripción</h3><span class="count">Título Décimo LFT &middot; solo asuntos sin demanda ni convenio</span></div>
    <div class="panel-body">
      ${withAlert.length ? withAlert.map(x=>alertRowHTML(x.k, x.p, x.lvl)).join("") : `<div class="empty">Sin asuntos con riesgo de prescripción pendiente. Los que ya tienen demanda presentada o convenio no corren este riesgo.</div>`}
    </div>
  </div>
  <div class="panel">
    <div class="panel-head"><h3>Convenios con cobro pendiente</h3><span class="count">${convPendientes.length}</span></div>
    <div class="panel-body">
      ${convPendientes.length ? convPendientes.map(k=>{
        const pago = proximoPago(k);
        return `
        <div class="alert-row" data-id="${k.id}">
          <span class="badge convenio" style="flex-shrink:0;">${fmtMoney(montoConvenio(k))}</span>
          <div class="alert-info">
            <div class="name">${escapeHTML(k.actor)} <span style="color:var(--gray); font-weight:400;">vs</span> ${escapeHTML(truncate(k.demandado,36))}</div>
            <div class="meta">${escapeHTML(truncate(k.ultima_nota,90))}</div>
          </div>
          <div style="text-align:right; flex-shrink:0;">
            <div style="font-size:10px; text-transform:uppercase; letter-spacing:.04em; color:var(--gray);">Pago agendado</div>
            <div style="font-size:13px; font-weight:700; color:${pago?'var(--ink)':'var(--gray)'};">${pago ? fmtDate(pago.fecha) : 'sin fecha'}</div>
          </div>
        </div>`;
      }).join("") : `<div class="empty">Sin convenios pendientes de cobro.</div>`}
    </div>
  </div>
  <div class="panel">
    <div class="panel-head"><h3>Actividad reciente</h3><span class="count">${recientes.length} registros</span></div>
    <div class="panel-body">
      ${recientes.map(k=>`
        <div class="alert-row" data-id="${k.id}">
          <div style="width:44px; text-align:center; font-size:11px; color:var(--gray);">${fmtDate(k.fecha_baja)}</div>
          <div class="alert-info">
            <div class="name">${escapeHTML(k.actor)} <span style="color:var(--gray); font-weight:400;">vs</span> ${escapeHTML(truncate(k.demandado,40))}</div>
            <div class="meta">${escapeHTML(truncate(k.ultima_nota || k.instancia || '', 90))}</div>
          </div>
          ${statusBadge(k)}
        </div>`).join("")}
    </div>
  </div>`;
}

function alertRowHTML(k, p, lvl){
  const labelMap = {crit:'Crítico', warn:'Próximo', ok:'Con margen'};
  const constanciaTxt = k.fecha_constancia ? `Constancia: sí (${fmtDate(k.fecha_constancia)})` : (k.fecha_inicio_conciliacion ? 'Constancia: pendiente' : 'Constancia: no aplica aún');
  return `<div class="alert-row" data-id="${k.id}">
    ${ringSVG(p.daysLeft, lvl)}
    <div class="alert-info">
      <div class="name">${escapeHTML(k.actor)} <span style="color:var(--gray); font-weight:400;">vs</span> ${escapeHTML(truncate(k.demandado,36))}</div>
      <div class="meta">Vence: ${fmtDate(dateToISO(p.deadline))} &middot; ${p.plazo.articulo} &middot; ${constanciaTxt} &middot; ${assignedLawyer(k)}</div>
    </div>
    <span class="badge ${lvl}">${labelMap[lvl] || lvl}</span>
  </div>`;
}

function dateToISO(d){ if(!d) return ""; return d.toISOString().slice(0,10); }
function truncate(s,n){ if(!s) return ""; return s.length>n? s.slice(0,n-1)+"…" : s; }
function escapeHTML(s){ if(s===null||s===undefined) return ""; return String(s).replace(/[&<>"']/g, c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }
// Botón de dictado por voz reutilizable (11 nov 2026) -- pedido explícito
// del usuario: "en todos lados donde se escriba texto". Antes solo vivía
// en la respuesta al supervisor (10 nov 2026); se generalizó para
// cualquier <textarea> del sistema en vez de reimplementar el Web Speech
// API en cada lugar. targetId debe ser el id de ese <textarea> -- el
// manejador de clic real es un solo listener delegado al final del
// archivo (ver '.btn-dictar' en document.addEventListener('click', ...)),
// así que aquí solo hace falta pintar el botón donde haga falta. Se omite
// solo si el navegador no soporta reconocimiento de voz (ej. Safari/iPhone).
function dictadoBotonHTML(targetId){
  if(!('webkitSpeechRecognition' in window || 'SpeechRecognition' in window)) return '';
  return `<button type="button" class="btn secondary btn-dictar" data-dictar-target="${targetId}" style="margin-top:6px; padding:4px 10px; font-size:11.5px;">🎤 Dictar</button>`;
}
// Hallazgo real: el panel "Pausados con algo sin contestar" se llenaba de
// casos donde el último mensaje del cliente era solo un cierre ("Gracias",
// "Listo", "Sale. Gracias", "Ok mil gracias"), que no necesita ninguna
// respuesta real. A diferencia de whatsapp_texto_es_cierre_simple() en
// whatsapp_helpers.php (que solo deja pasar una palabra exacta, para ser
// muy conservador en el backend), aquí basta con que TODAS las palabras
// del mensaje sean de este vocabulario de cierre -- es solo para no
// ensuciar una lista visual, no para decidir si el bot contesta o no.
function esCierreSimple(texto){
  const limpio = (texto||'').trim();
  if(!limpio || limpio.length>25 || limpio.includes('?')) return false;
  const palabras = limpio.toLowerCase().match(/\p{L}+/gu);
  if(!palabras || !palabras.length) return !/\p{L}/u.test(limpio); // puro emoji/puntuación
  const vocabulario = new Set(['gracias','mil','muchas','ok','oka','okay','okey','va','si','sii','vale','listo','perfecto','entendido','de','acuerdo','nada','sale','claro','que','gusto']);
  return palabras.every(w => vocabulario.has(w));
}

// Contenido de una burbuja de mensaje de WhatsApp -- normalmente solo
// texto, pero si el cliente mandó una imagen o documento (comprobante,
// etc.) se muestra la miniatura o un enlace en vez del placeholder de
// texto que se generó al guardarlo. El link real (con sesión/cookie) lo
// sirve whatsapp_media_ver.php.
function mensajeContenidoHTML(m){
  if(!m.media_ruta) return escapeHTML(m.texto);
  const url = API_BASE + 'whatsapp_media_ver.php?id=' + m.id;
  const esImagen = (m.media_mime || '').startsWith('image/');
  // El texto guardado es o una nota/caption real del cliente, o un
  // placeholder generado por el servidor entre paréntesis -- solo se
  // muestra si es una nota real.
  const notaReal = m.texto && !/^\(/.test(m.texto) ? `<div style="margin-top:4px;">${escapeHTML(m.texto)}</div>` : '';
  if(esImagen){
    return `<a href="${url}" target="_blank" rel="noopener"><img src="${url}" style="max-width:220px; max-height:220px; border-radius:6px; display:block;" alt="Imagen adjunta"></a>${notaReal}`;
  }
  return `<a href="${url}" target="_blank" rel="noopener" style="text-decoration:underline;">📎 Ver documento adjunto</a>${notaReal}`;
}

// Línea pequeña bajo cada burbuja (quién la mandó y cuándo), con un
// enlace para borrar el mensaje -- solo visible para Administrador, es
// una acción destructiva y sin deshacer.
function mensajeMetaHTML(m, etiquetaSaliente){
  const quien = m.direccion==='saliente' ? (m.respondido_por==='humano'?etiquetaSaliente:'Bot') : 'Cliente';
  const borrar = CURRENT_USER.role === 'Administrador'
    ? ` &middot; <a href="#" data-borrar-mensaje="${m.id}" style="color:inherit; opacity:.7; text-decoration:none;" title="Borrar este mensaje">🗑</a>`
    : '';
  return `${quien} &middot; ${fmtFechaHora(m.creado_en)}${borrar}`;
}

// Borra un mensaje (con confirmación) y vuelve a cargar/renderizar el
// hilo indicado -- $recargar es una función async que ya sabe cómo
// recargar los mensajes y volver a pintar la vista donde se llamó.
async function borrarMensajeWhatsapp(id, recargar){
  if(!confirm('¿Borrar este mensaje? No se puede deshacer.')) return;
  try{
    await api('POST', 'whatsapp_mensaje_borrar.php', {id: parseInt(id)});
    await recargar();
  }catch(err){ alert('No se pudo borrar: ' + err.message); }
}

function statusBadge(k){
  const stage = caseStage(k);
  if(stage === "pagado") return `<span class="badge closed">Pagado</span>`;
  if(stage === "desistio") return `<span class="badge closed">Cliente desistió</span>`;
  if(stage === "concluido_manual") return `<span class="badge closed">Concluido</span>`;
  if(stage === "convenio") return `<span class="badge convenio">Convenio &middot; cobro pendiente</span>`;
  if(stage === "juicio") return `<span class="badge interrumpida">Demanda presentada</span>`;
  if(stage === "constancia_demanda") return `<span class="badge warn">Constancia recibida · falta demandar</span>`;
  const lvl = alertLevel(k);
  const labelMap = {crit:'Crítico', warn:'Próximo', ok:'Con margen', unknown:'Sin fecha'};
  return `<span class="badge ${lvl==='unknown'?'closed':lvl}">${labelMap[lvl]||k.status||''}</span>`;
}

// Versión en texto plano del mismo estatus que statusBadge() le muestra al
// abogado en la lista -- para mandarle a la IA de búsqueda semántica el
// mismo dato que ve un humano, en vez de dejarla adivinar del texto crudo
// importado (k.status), que puede estar desactualizado o no tener nada
// que ver con "pagado"/"convenio"/"demanda presentada".
function estatusCalculadoTexto(k){
  const stage = caseStage(k);
  if(stage === "pagado") return "Pagado (ya cobrado -- el asunto está Concluido)";
  if(stage === "desistio") return "Cliente desistió (el asunto está Concluido)";
  if(stage === "concluido_manual") return "Concluido (marcado manualmente por el abogado, sin importar la última etapa de la bitácora)";
  if(stage === "convenio") return "Convenio pactado, cobro TODAVÍA pendiente (no se ha pagado)";
  if(stage === "juicio") return "Demanda presentada, en juicio";
  if(stage === "constancia_demanda") return "Recibió constancia de no conciliación, falta presentar demanda";
  return "En conciliación / trámite previo a demanda, sin convenio todavía";
}

// Resumen compacto de un expediente para la búsqueda con lenguaje natural
// -- solo campos ya capturados en el sistema (nunca el contenido de los
// documentos subidos), para que la IA pueda filtrar/priorizar sin tener
// que leer nada nuevo ni inventar datos que no estén aquí.
function resumenBusquedaCaso(k){
  const partes = [];
  const add = (label, val) => { if(val !== null && val !== undefined && val !== '') partes.push(`${label}: ${val}`); };
  add('Actor', k.actor);
  add('Demandado', k.demandado);
  add('Giro de la empresa', k.giro_empresa);
  add('Tipo de asunto', k.tipo_asunto || 'Despido');
  add('Puesto', k.puesto);
  if(k.antiguedad_anios != null) add('Antigüedad', Math.round(k.antiguedad_anios*10)/10 + ' años');
  add('Fecha de ingreso', k.fecha_ingreso);
  add('Fecha de baja', k.fecha_baja);
  if(k.salario_diario) add('Salario diario', fmtMoney(k.salario_diario));
  add('Status (texto crudo importado -- no usar para determinar si está pagado/concluido, puede estar desactualizado)', k.status);
  // El badge "Estatus" que ve el abogado en la lista NO sale de este texto
  // crudo -- sale de caseStage(), que cruza el status importado con la
  // bitácora y el convenio manual (más recientes y confiables). Sin este
  // campo calculado, la IA solo tenía el texto crudo de arriba para
  // preguntas de "pagado"/"convenio pendiente de cobro"/"demanda
  // presentada", y adivinaba mal.
  add('Estatus del asunto (calculado, es el que se ve en la lista)', estatusCalculadoTexto(k));
  const instanciaTexto = k.tribunal || k.junta || k.instancia || '';
  add('Instancia/Tribunal', instanciaTexto);
  // La IA no siempre distingue bien "local" vs "federal" leyendo el
  // nombre completo de la instancia (ej. "Séptimo Tribunal Laboral
  // Federal CDMX") -- se calcula aquí de forma determinística en vez de
  // dejárselo a su criterio, para que preguntas como "tribunales locales"
  // filtren bien.
  if(instanciaTexto) add('Jurisdicción', /federal/i.test(instanciaTexto) ? 'Federal' : 'Local');
  add('Etapa procesal', etapaActualInfo(k).label);
  add('Abogado asignado', assignedLawyer(k));
  // OJO: "Fecha de ingreso" (arriba) es cuándo empezó la relación laboral
  // del cliente, NO cuándo se llegó a un convenio -- son cosas totalmente
  // distintas y la IA las confundía al no tener un campo de fecha propio
  // para el convenio (se detectó buscando "convenios celebrados en mayo":
  // regresaba casos sin convenio, o con convenio pero de otro mes, solo
  // porque el ingreso caía en mayo). Por eso el convenio trae su propia
  // fecha aquí, calculada de forma determinística -- nunca se le deja a la
  // IA inferirla del ingreso.
  if(tieneConvenio(k)){
    add('Convenio', 'monto ' + fmtMoney(montoConvenio(k)));
    const metaConv = getMeta(k.id);
    const etapaConvenio = metaConv.etapas && metaConv.etapas.conciliacion_convenio;
    if(etapaConvenio && etapaConvenio.fecha) add('Fecha en que se llegó al convenio (bitácora)', etapaConvenio.fecha);
    if(metaConv.convenio_manual && metaConv.convenio_manual.activo && metaConv.convenio_manual.fecha_pago) {
      add('Fecha de pago pactada del convenio', metaConv.convenio_manual.fecha_pago);
    }
  }
  partes.push(estaConcluido(k) ? 'Asunto CONCLUIDO' : 'Asunto ACTIVO');
  const det = juicioDetenido(k);
  if(det) add('Días sin movimiento', det.dias);
  return `#${k.id} — ${partes.join(' | ')}`;
}

async function cargarBusquedaIA(){
  const pregunta = BUSQUEDA_IA_PREGUNTA.trim();
  if(!pregunta || BUSQUEDA_IA_STATE.cargando) return;
  BUSQUEDA_IA_STATE = {cargando:true, resultados:null, error:null, respuesta:'', etiqueta:''};
  renderViewBody();
  try{
    // El servidor agrega a cada expediente sus términos, agenda, acción
    // sugerida del Informe ejecutivo, último acuerdo y preguntas (ver
    // api/busqueda_helpers.php). Por defecto solo activos.
    const casos = visibleCases()
      .filter(k=> BUSQUEDA_IA_INCLUIR_CONCLUIDOS || !estaConcluido(k))
      .map(k=> ({id:k.id, resumen: resumenBusquedaCaso(k)}));
    const r = await api('POST', 'busqueda_semantica.php', {pregunta, casos});
    BUSQUEDA_IA_STATE = {cargando:false, resultados:r.resultados || [], error:null, respuesta:r.respuesta || '', etiqueta:pregunta};
  }catch(err){
    BUSQUEDA_IA_STATE = {cargando:false, resultados:null, error:'No se pudo buscar: ' + err.message, respuesta:'', etiqueta:''};
  }
  renderViewBody();
}

// Botones rápidos (29 nov 2026): filtros directos, SIN IA (costo $0, al
// instante). Usan las mismas listas que el resto del sistema: TERMINOS
// (Términos por desahogar), juicioDetenido() y SUPERVISOR_PREGUNTAS.
const BUSQUEDA_RAPIDA = {
  vence_semana: 'Vence en 5 días hábiles o menos',
  audiencias: 'Audiencias próximas',
  sin_movimiento_30: 'Sin movimiento hace 30 días o más',
  sin_movimiento: 'Sin movimiento hace 60 días o más',
  preguntas: 'Con preguntas al abogado sin contestar',
};
function busquedaRapidaResultados(tipo){
  const visibles = new Map(visibleCases().filter(k=> BUSQUEDA_IA_INCLUIR_CONCLUIDOS || !estaConcluido(k)).map(k=> [String(k.id), k.id]));
  const porId = new Map(); // id -> {orden, razones[]}
  const agregar = (id, orden, razon) => {
    if(!visibles.has(String(id))) return;
    const r = porId.get(String(id)) || {id: visibles.get(String(id)), orden, razones:[]};
    r.orden = r.orden < orden ? r.orden : orden;
    r.razones.push(razon);
    porId.set(String(id), r);
  };
  if(tipo === 'vence_semana' || tipo === 'audiencias'){
    TERMINOS.forEach(t=>{
      const esAud = t.origen === 'audiencia';
      if(tipo === 'audiencias' ? !esAud : (esAud || t.restantes > 5)) return;
      agregar(t.expediente_id, t.vence, `${t.que} — ${fmtDate(t.vence)}${t.hora ? ' ' + t.hora : ''} (${terminoRestantesTxt(t.restantes)})`);
    });
  } else if(tipo === 'sin_movimiento' || tipo === 'sin_movimiento_30'){
    const minimo = tipo === 'sin_movimiento' ? 60 : 30;
    visibleCases().forEach(k=>{
      const d = juicioDetenido(k);
      if(d && d.dias >= minimo) agregar(k.id, String(99999 - d.dias).padStart(6,'0'), `Sin movimiento hace ${d.dias} días (último: ${fmtDate(d.ultima)})`);
    });
  } else if(tipo === 'preguntas'){
    (SUPERVISOR_PREGUNTAS || []).filter(p=> p.estado === 'pendiente').forEach(p=>{
      agregar(p.expediente_id, String(p.creado_en || ''), 'Pregunta pendiente: ' + truncate(p.pregunta || '', 90));
    });
  }
  return [...porId.values()].sort((a,b)=> a.orden < b.orden ? -1 : a.orden > b.orden ? 1 : 0)
    .map(r=> ({id:r.id, razon:r.razones.join(' · ')}));
}
async function busquedaRapida(tipo){
  if(tipo === 'vence_semana' || tipo === 'audiencias') await loadTerminos();
  if(tipo === 'preguntas') await loadSupervisorPreguntas();
  const resultados = busquedaRapidaResultados(tipo);
  BUSQUEDA_IA_STATE = {cargando:false, resultados, error:null, etiqueta:BUSQUEDA_RAPIDA[tipo],
    respuesta: resultados.length ? `${resultados.length} expediente(s).` : 'Ninguno.'};
  renderViewBody();
}

function expedientesHTML(){
  const statuses = ["todos","activos","concluidos","alerta", ...new Set(visibleCases().map(k=>(k.status||'').toLowerCase()).filter(Boolean))];
  const chipLabel = {todos:'Todos', activos:'Activos', concluidos:'Concluidos', alerta:'Con alerta'};

  const buscando = BUSQUEDA_IA_ACTIVA && BUSQUEDA_IA_STATE.resultados !== null && !BUSQUEDA_IA_STATE.cargando;
  const razonPorId = {};
  let list;
  if(buscando){
    BUSQUEDA_IA_STATE.resultados.forEach(r=> razonPorId[r.id] = r.razon);
    list = BUSQUEDA_IA_STATE.resultados.map(r=> findCase(r.id)).filter(Boolean);
  } else {
    list = filteredCases();
    if(ORDEN_RECIENTES){
      list = list.slice().sort((a,b)=> String(getMeta(b.id).creado_en||'').localeCompare(String(getMeta(a.id).creado_en||'')) || (b.id - a.id));
    }
  }
  const etiquetasIA = meta => (meta.alta_ia ? ' <span class="badge" style="background:#e8f0fb; color:#2b4f86; font-size:10px;" title="Se dio de alta con 🤖 Nuevo con IA">🤖 Alta con IA</span>'
    : (meta.datos_ia ? ' <span class="badge" style="background:#f2efe6; color:#7a6630; font-size:10px;" title="La IA llenó datos leyendo sus documentos (ver Actividad de la IA)">🤖 Datos por IA</span>' : ''));

  return `
  <div class="filters" style="justify-content:space-between; display:flex; flex-wrap:wrap; gap:10px;">
    <div class="filters" style="margin:0;">
      ${statuses.map(s=>`<div class="chip ${FILTER_STATUS===s?'active':''}" data-s="${escapeHTML(s)}">${chipLabel[s] || capitalize(s)}</div>`).join("")}
      <div class="chip ${ORDEN_RECIENTES?'active':''}" id="recientesChip" title="Ordena del más nuevo al más viejo y muestra la fecha de alta">🆕 Recientes</div>
    </div>
    <div style="display:flex; gap:8px;">
      <button class="btn secondary" id="busquedaIAToggleBtn">${BUSQUEDA_IA_ACTIVA ? '✕ Cerrar búsqueda con IA' : '🔎 Buscar con lenguaje natural (IA)'}</button>
      <button class="btn secondary" id="nuevoExpedienteIABtn" title="Sube la demanda, los datos que mandó el cliente, INE, CURP, IMSS o capturas, y la IA llena los datos sola">🤖 Nuevo con IA</button>
      <button class="btn" id="nuevoExpedienteBtn">+ Nuevo expediente</button>
    </div>
  </div>
  ${BUSQUEDA_IA_ACTIVA ? `
  <div class="panel" style="margin-bottom:14px;">
    <div class="panel-body" style="padding:16px 20px;">
      <div style="display:flex; gap:10px; flex-wrap:wrap;">
        <input type="text" id="busquedaIAInput" placeholder='Ej. "casos de despido con más de 10 años de antigüedad"' value="${escapeHTML(BUSQUEDA_IA_PREGUNTA)}" style="flex:1; min-width:260px; padding:9px 12px; border:1px solid var(--border); border-radius:8px;">
        <button class="btn" id="busquedaIABuscarBtn" ${BUSQUEDA_IA_STATE.cargando?'disabled':''}>${BUSQUEDA_IA_STATE.cargando ? 'Buscando <span class="loading-dots"><span></span><span></span><span></span></span>' : 'Buscar'}</button>
        ${BUSQUEDA_IA_STATE.resultados !== null ? `<button class="btn secondary" id="busquedaIALimpiarBtn">Quitar búsqueda</button>` : ''}
      </div>
      <div style="display:flex; gap:8px; flex-wrap:wrap; margin-top:10px; align-items:center;">
        <span style="font-size:12px; color:var(--gray);">Rápidas (sin IA, gratis):</span>
        ${Object.entries(BUSQUEDA_RAPIDA).map(([k,l])=>`<button class="chip busquedaRapidaBtn" data-tipo="${k}" style="border:1px solid var(--border); cursor:pointer;">${escapeHTML(l)}</button>`).join('')}
      </div>
      <label style="display:flex; gap:6px; align-items:center; font-size:12px; color:var(--gray); margin-top:10px; cursor:pointer;">
        <input type="checkbox" id="busquedaIAConcluidos" ${BUSQUEDA_IA_INCLUIR_CONCLUIDOS?'checked':''}> Incluir concluidos
      </label>
      <div style="font-size:11.5px; color:var(--gray); margin-top:8px;">La IA revisa datos capturados, términos, agenda, acción sugerida del Informe ejecutivo, último acuerdo y preguntas al abogado de cada expediente (no lee los PDF).</div>
      ${BUSQUEDA_IA_STATE.cargando ? `<div class="notice" style="margin-top:12px; display:flex; align-items:center; gap:10px;"><span class="loading-dots" style="color:var(--brass);"><span></span><span></span><span></span></span> Revisando tus expedientes…</div>` : ''}
      ${BUSQUEDA_IA_STATE.error ? `<div class="notice" style="margin-top:12px; border-left:3px solid var(--red);">${escapeHTML(BUSQUEDA_IA_STATE.error)}</div>` : ''}
      ${buscando && BUSQUEDA_IA_STATE.respuesta ? `<div class="notice" style="margin-top:12px; border-left:3px solid var(--brass);">${escapeHTML(BUSQUEDA_IA_STATE.respuesta)}</div>` : ''}
      ${buscando ? `<div style="margin-top:10px; font-size:12.5px; color:var(--gray);">${list.length} resultado(s) para "${escapeHTML(BUSQUEDA_IA_STATE.etiqueta || BUSQUEDA_IA_PREGUNTA)}"</div>` : ''}
    </div>
  </div>` : ''}
  <div class="panel">
    <div class="panel-head"><h3>Listado de asuntos</h3><span class="count">${list.length}${buscando?'':' de '+visibleCases().length}</span></div>
    <div class="panel-body" style="padding:0; overflow-x:auto;">
      <table style="min-width:1000px;">
        <thead><tr><th>Actor</th><th>Demandado</th><th>Expediente</th><th>Instancia</th><th>Socio</th><th>Estatus</th><th>Activo</th><th>Alerta / Amparo</th></tr></thead>
        <tbody>
          ${list.map(k=>{
            const p = computePrescripcion(k);
            const meta = getMeta(k.id);
            return `<tr data-id="${k.id}">
              <td><strong>${escapeHTML(k.actor)}</strong>${etiquetasIA(meta)}<div style="font-size:11px; color:${razonPorId[k.id]?'var(--brass)':'var(--gray)'}; font-style:${razonPorId[k.id]?'italic':'normal'};">${escapeHTML(razonPorId[k.id] || k.puesto||'')}</div>${ORDEN_RECIENTES && !buscando && meta.creado_en ? `<div style="font-size:11px; color:var(--brass);">Alta: ${escapeHTML(fmtDate(String(meta.creado_en).slice(0,10)))}</div>` : ''}</td>
              <td>${escapeHTML(truncate(k.demandado,32))}</td>
              <td class="exp-code">${escapeHTML(k.exp||'—')}</td>
              <td>${escapeHTML(truncate(k.tribunal || k.junta || k.instancia || '', 26))}</td>
              <td class="abogado-tag">${escapeHTML(truncate(assignedLawyer(k),18))}</td>
              <td>${statusBadge(k)}</td>
              <td>${estaConcluido(k) ? '<span class="badge closed">Concluido</span>' : '<span class="badge ok">Activo</span>'}</td>
              <td style="white-space:nowrap;">${ p && !isCaseClosed(k.status) ? (p.daysLeft+' d.') : '—'} ${meta.amparo_activo? '<span class="badge interrumpida">Amparo</span>' : ''}</td>
            </tr>`;
          }).join("") || `<tr><td colspan="8" class="empty">${buscando ? 'Sin resultados para esa pregunta.' : 'Sin resultados para el filtro/búsqueda actual.'}</td></tr>`}
        </tbody>
      </table>
    </div>
  </div>`;
}
function capitalize(s){ return s? s.charAt(0).toUpperCase()+s.slice(1) : s; }

function alertasHTML(){
  const all = visibleCases();
  const list = all.filter(isPrescripcionRelevant)
    .map(k=>({k, p:computePrescripcion(k), lvl:alertLevel(k)}))
    .filter(x=>x.p)
    .sort((a,b)=>a.p.daysLeft-b.p.daysLeft);
  const crit = list.filter(x=>x.lvl==='crit');
  const warn = list.filter(x=>x.lvl==='warn');
  const ok = list.filter(x=>x.lvl==='ok');
  const excluidosJuicio = all.filter(k=>caseStage(k)==='juicio');
  const excluidosConvenio = all.filter(k=>caseStage(k)==='convenio');
  return `
  <div class="panel"><div class="panel-head"><h3>&#128308; Críticas — 10 días o menos</h3><span class="count">${crit.length}</span></div>
    <div class="panel-body">${crit.length? crit.map(x=>alertRowHTML(x.k,x.p,x.lvl)).join(""): '<div class="empty">Sin alertas críticas.</div>'}</div></div>
  <div class="panel"><div class="panel-head"><h3>&#128992; Próximas — 11 a 30 días</h3><span class="count">${warn.length}</span></div>
    <div class="panel-body">${warn.length? warn.map(x=>alertRowHTML(x.k,x.p,x.lvl)).join(""): '<div class="empty">Sin asuntos en este rango.</div>'}</div></div>
  <div class="panel"><div class="panel-head"><h3>&#128994; Con margen — más de 30 días</h3><span class="count">${ok.length}</span></div>
    <div class="panel-body">${ok.length? ok.map(x=>alertRowHTML(x.k,x.p,x.lvl)).join(""): '<div class="empty">Sin asuntos en este rango.</div>'}</div></div>
  <div class="panel"><div class="panel-head"><h3>Sin riesgo de prescripción (ya superada)</h3><span class="count">${excluidosJuicio.length + excluidosConvenio.length}</span></div>
    <div class="panel-body">
      ${[...excluidosJuicio, ...excluidosConvenio].map(k=>`
        <div class="alert-row" data-id="${k.id}">
          <div class="alert-info">
            <div class="name">${escapeHTML(k.actor)} <span style="color:var(--gray); font-weight:400;">vs</span> ${escapeHTML(truncate(k.demandado,36))}</div>
            <div class="meta">${caseStage(k)==='juicio' ? 'Demanda ya presentada — prescripción interrumpida (Art. 521-I LFT)' : 'Convenio alcanzado — ya no aplica el plazo de dos meses'}</div>
          </div>
          ${statusBadge(k)}
        </div>`).join("") || '<div class="empty">—</div>'}
    </div>
  </div>
  <div class="notice" style="max-width:100%;">Herramienta de apoyo interno. El cómputo se basa en el Art. 518 de la LFT y en el criterio de la Segunda Sala de la SCJN sobre meses de calendario completos (suspensión durante conciliación, Art. 521 fracc. III). Los asuntos con demanda ya presentada o con convenio alcanzado no se incluyen porque la prescripción del Art. 518 ya quedó interrumpida o superada. No sustituye la verificación manual del calendario oficial de cada Tribunal o Centro de Conciliación, incluyendo días inhábiles específicos.</div>
  `;
}

const HONORARIO_PCT = 0.30;
// El honorario del despacho (30% del convenio) se reparte entre el socio
// que cobró el caso y Rubén (despacho) -- 40/60 respectivamente.
const HONORARIO_SOCIO_PCT = 0.40;
const HONORARIO_RUBEN_PCT = 0.60;

function conceptoRow(nombre, fundamento, monto, destacado){
  if(monto===null || monto===undefined) return '';
  return `<div class="crow${destacado?' crow-total':''}">
    <div><div class="cname">${escapeHTML(nombre)}</div><div class="cfund">${escapeHTML(fundamento)}</div></div>
    <div class="camt">${fmtMoney(monto)}</div>
  </div>`;
}

function conceptoRowNum(nombre, fundamento, numero, destacado){
  if(numero===null || numero===undefined) return '';
  return `<div class="crow${destacado?' crow-total':''}">
    <div><div class="cname">${escapeHTML(nombre)}</div><div class="cfund">${escapeHTML(fundamento)}</div></div>
    <div class="camt">${numero}</div>
  </div>`;
}

function abrirReporteEjecutivoPDF(){
  const list = visibleCases();
  const activos = list.filter(k=>!estaConcluido(k));
  const enJuicio = list.filter(k=>caseStage(k)==='juicio');
  const conConvenioPend = list.filter(k=>tieneConvenio(k) && caseStage(k)!=='pagado');
  const pagados = list.filter(k=>caseStage(k)==='pagado');
  const conv = convenioSummary();

  const conResultado = list.map(k=>({k, r:resultadoAsunto(k)})).filter(x=>x.r);
  const exitosos = conResultado.filter(x=> RESULTADO_LABEL[x.r].exito === true).length;
  const noExitosos = conResultado.filter(x=> RESULTADO_LABEL[x.r].exito === false).length;
  const baseExito = exitosos + noExitosos;
  const tasaExito = baseExito>0 ? (exitosos/baseExito*100) : null;

  const rango = rangoPeriodo('mes_actual');
  const pagosDelMes = todosLosPagosCobrados().filter(p=> p.fecha >= rango.desde && p.fecha <= rango.hasta);
  const totalMes = pagosDelMes.reduce((s,p)=> s + (p.monto||0), 0);

  const porAbogado = {};
  list.forEach(k=>{
    const n = assignedLawyer(k);
    if(!porAbogado[n]) porAbogado[n] = {asuntos:0, cobradoMes:0};
    porAbogado[n].asuntos++;
  });
  pagosDelMes.forEach(p=>{
    const n = assignedLawyer(p.k);
    if(!porAbogado[n]) porAbogado[n] = {asuntos:0, cobradoMes:0};
    porAbogado[n].cobradoMes += (p.monto||0);
  });

  const grupos = {};
  list.forEach(k=>{
    const key = normalizarDemandado(k.demandado);
    if(!key) return;
    if(!grupos[key]) grupos[key] = {nombre:k.demandado, count:0};
    grupos[key].count++;
  });
  const topDemandados = Object.values(grupos).filter(g=>g.count>1).sort((a,b)=>b.count-a.count).slice(0,5);

  let filas = '';
  filas += `<div class="csection">RESUMEN GENERAL</div>`;
  filas += conceptoRowNum('Asuntos activos', 'Todos los que no han concluido', activos.length);
  filas += conceptoRowNum('En juicio (demanda presentada)', '—', enJuicio.length);
  filas += conceptoRowNum('Con convenio pendiente de cobro', '—', conConvenioPend.length);
  filas += conceptoRowNum('Concluidos / pagados', '—', pagados.length);

  filas += `<div class="csection">INGRESOS DEL MES ACTUAL (${fmtDate(rango.desde)} – ${fmtDate(rango.hasta)})</div>`;
  filas += conceptoRow('Total cobrado este mes', pagosDelMes.length+' pago(s)', totalMes, true);
  filas += conceptoRow('Honorario del despacho (30%)', '—', totalMes*HONORARIO_PCT);

  filas += `<div class="csection">POR ABOGADO</div>`;
  Object.keys(porAbogado).sort((a,b)=>porAbogado[b].asuntos-porAbogado[a].asuntos).forEach(n=>{
    filas += conceptoRow(n + ' — ' + porAbogado[n].asuntos + ' asunto(s)', 'Cobrado este mes', porAbogado[n].cobradoMes);
  });

  filas += `<div class="csection">TASA DE ÉXITO</div>`;
  filas += conceptoRowNum('Tasa de éxito (convenios + sentencias favorables)', baseExito+' asunto(s) con resultado a favor o en contra', tasaExito!=null? tasaExito.toFixed(0)+'%' : '—', true);
  filas += conceptoRowNum('Asuntos con resultado registrado', 'De ' + list.length + ' en total', conResultado.length);

  if(topDemandados.length){
  filas += `<div class="csection">EMPRESAS DEMANDADAS MÁS FRECUENTES</div>`;
    topDemandados.forEach(g=>{
      filas += conceptoRowNum(g.nombre, 'Asuntos con esta empresa', g.count);
    });
  }

  const hoy = fmtDate(dateToISO(new Date()));
  const html = `<!DOCTYPE html><html lang="es-MX"><head><meta charset="utf-8">
  <title>Reporte ejecutivo — ${hoy}</title>
  <style>
    @media print{ @page{ margin:0; } body{ -webkit-print-color-adjust:exact; print-color-adjust:exact; } }
    *{box-sizing:border-box;}
    body{font-family:'Segoe UI', Arial, sans-serif; margin:0; padding:0; background:#f6f3ec; color:#16233d;}
    .sheet{max-width:720px; margin:24px auto; background:#fff; border-radius:8px; overflow:hidden; box-shadow:0 4px 18px rgba(0,0,0,.12);}
    .band{background:linear-gradient(105deg,#16233d 0%,#1e3358 70%,#24406b 100%); border-bottom:3px solid #a9814a; padding:26px 30px 22px;}
    .band img{max-width:190px; height:auto; display:block; margin-bottom:14px;}
    .band .kicker{font-family:'Courier New',monospace; font-size:10px; letter-spacing:.14em; color:#cdb27a; margin-bottom:6px;}
    .band .title{font-size:21px; font-weight:600; color:#fff;}
    .meta{padding:18px 30px 4px; display:flex; justify-content:space-between; font-size:11px; color:#68707e; letter-spacing:.04em;}
    .content{padding:6px 30px 26px;}
    .csection{font-family:'Courier New',monospace; font-size:10px; letter-spacing:.1em; color:#68707e; border-bottom:1px solid #e3dccb; padding:16px 0 5px; margin-top:6px; text-transform:uppercase;}
    .crow{display:flex; justify-content:space-between; align-items:baseline; padding:10px 0; border-bottom:1px dotted #c9c2ab;}
    .cname{font-size:13.5px; color:#16233d;}
    .cfund{font-family:'Courier New',monospace; font-size:10px; color:#68707e; margin-top:2px;}
    .camt{font-size:14px; font-weight:600; color:#16233d; white-space:nowrap; padding-left:14px;}
    .crow-total{background:#f6f3ec; margin:4px -14px 0; padding:12px 14px; border-radius:6px; border-bottom:none;}
    .crow-total .cname{font-weight:700;}
    .crow-total .camt{color:#a9814a; font-size:16px;}
    .foot{padding:16px 30px 26px; font-size:10.5px; color:#68707e; line-height:1.5; border-top:1px solid #e3dccb;}
    .printbar{max-width:720px; margin:14px auto; text-align:right;}
    .printbar button{background:#16233d; color:#fff; border:none; padding:10px 18px; border-radius:8px; font-size:13px; cursor:pointer;}
    @media print{ .printbar{display:none;} body{background:#fff;} .sheet{box-shadow:none; margin:0; max-width:100%; border-radius:0;} }
  </style></head>
  <body>
    <div class="printbar"><button onclick="window.print()">Imprimir / Guardar como PDF</button></div>
    <div class="sheet">
      <div class="band">
        <img src="data:image/png;base64,${LOGO_DESPACHO_B64}" alt="Expertos Laborales">
        <div class="kicker">— REPORTE EJECUTIVO INTERNO</div>
        <div class="title">Panorama del despacho</div>
      </div>
      <div class="meta"><span>${escapeHTML(CURRENT_USER.name)}</span><span>${hoy}</span></div>
      <div class="content">${filas}</div>
      <div class="foot">Generado automáticamente a partir de los asuntos visibles para tu usuario en el sistema. Los montos de convenios provienen de las notas y pagos capturados; verifica cifras importantes antes de usarlas en una presentación externa.</div>
    </div>
  </body></html>`;
  const w = window.open('', '_blank');
  if(w){ w.document.write(html); w.document.close(); }
}

function abrirCalculoPDF(k){
  const liq = computeLiquidacion(k);
  if(!liq){
    alert('Falta fecha de ingreso, fecha de baja o salario diario para poder calcular la liquidación. Captúralos en "Editar datos".');
    return;
  }
  const sc = computeSalariosCaidos(k);
  const hoy = fmtDate(dateToISO(new Date()));
  const totalGeneral90 = liq.total90 + (sc? sc.total : 0);

  let filas = '';
  filas += `<div class="csection">DATOS DEL EXPEDIENTE</div>`;
  filas += conceptoRowNum('Fecha de ingreso', '—', fmtDate(k.fecha_ingreso));
  filas += conceptoRowNum('Fecha de baja', '—', fmtDate(k.fecha_baja));
  filas += conceptoRowNum('Salario diario', '—', fmtMoney(k.salario_diario));
  filas += conceptoRowNum('Salario diario integrado (SDI)', liq.sdiReal ? '—' : 'Aproximado — no capturado, se usó el salario diario', fmtMoney(liq.sdiUsado));

  filas += `<div class="csection">INDEMNIZACIÓN CONSTITUCIONAL — ART. 48 Y 50 LFT</div>`;
  filas += conceptoRow('Indemnización constitucional (90 días — 3 meses de salario)', 'Art. 48 y 50, fracc. II, LFT', liq.indemnizacion90);

  if(liq.diasDevengados > 0){
    filas += `<div class="csection">SALARIOS DEVENGADOS PENDIENTES DE PAGO</div>`;
    filas += conceptoRow('Salarios devengados pendientes (' + liq.diasDevengados + ' día(s))', 'Art. 82 LFT' + (liq.devengadosPosibleprescripcion? ' — parte podría estar prescrita, Art. 516':''), liq.salariosDevengadosMonto);
  }

  filas += `<div class="csection">PRESTACIONES PROPORCIONALES</div>`;
  filas += conceptoRow('Prima de antigüedad (12 días × ' + liq.aniosDec.toFixed(2) + ' años' + (liq.primaTopada? ', topada a 2× salario mínimo':'') + ')', 'Art. 162 LFT', liq.primaAntiguedad);
  filas += conceptoRow('Vacaciones (' + liq.vacacionesDiasProp.toFixed(2) + ' días del periodo en curso' + (liq.vacAntDias>0? ' + '+liq.vacAntDias+' de periodos anteriores':'') + ')', 'Art. 76-79 LFT' + (liq.vacAntDias>0? ' y 516':''), liq.vacacionesMonto);
  filas += conceptoRow('Prima vacacional (' + liq.primaVacacionalPct + '% sobre vacaciones' + (liq.primaVacacionalPct>25? ' — pactada por contrato':'') + ')', 'Art. 80 LFT', liq.primaVacacionalMonto);
  filas += conceptoRow('Aguinaldo proporcional (' + liq.aguinaldoDias.toFixed(2) + ' días' + (liq.aguinaldoDiasBase!==15? ', '+liq.aguinaldoDiasBase+' días pactados':'') + ')', 'Art. 87 LFT', liq.aguinaldoMonto);

  if(liq.prestacionesExtra.length){
    filas += `<div class="csection">PRESTACIONES ADICIONALES (CAPTURADAS A MANO)</div>`;
    liq.prestacionesExtra.forEach(pr=>{
      filas += conceptoRow(pr.concepto, 'Capturado manualmente', parseFloat(pr.monto) || 0);
    });
  }

  if(sc){
    filas += `<div class="csection">SALARIOS CAÍDOS E INTERESES — ART. 48 LFT${!sc.sdiReal? ' (aprox., sin salario integrado capturado)':''}${sc.sdiSospechoso? ' (aprox., dato de salario integrado inconsistente)':''}</div>`;
    filas += conceptoRow('Salarios caídos (' + sc.diasCaidos + ' días desde el despido)', 'Art. 48 LFT, párr. 2 — tope de 12 meses', sc.salariosCaidos);
    if(sc.excedioTope){
      filas += conceptoRow('Intereses (2% mensual capitalizable, ' + sc.mesesIntereses + ' mes(es) sobre 15 meses de salario)', 'Art. 48 LFT, párr. 3', sc.intereses);
    }
    filas += conceptoRow('Total salarios caídos + intereses', 'Art. 48 LFT', sc.total, true);
  }

  filas += `<div class="csection">TOTAL DEL CÁLCULO</div>`;
  filas += conceptoRow('Total general' + (sc?' (indemnización + salarios caídos + intereses)':''), 'Suma de los conceptos anteriores', totalGeneral90, true);

  const html = `<!DOCTYPE html><html lang="es-MX"><head><meta charset="utf-8">
  <title>Cálculo — ${escapeHTML(k.actor||'')}</title>
  <style>
    @media print{ @page{ margin:0; } body{ -webkit-print-color-adjust:exact; print-color-adjust:exact; } }
    *{box-sizing:border-box;}
    body{font-family:'Segoe UI', Arial, sans-serif; margin:0; padding:0; background:#f6f3ec; color:#16233d;}
    .sheet{max-width:720px; margin:24px auto; background:#fff; border-radius:8px; overflow:hidden; box-shadow:0 4px 18px rgba(0,0,0,.12);}
    .band{background:linear-gradient(105deg,#16233d 0%,#1e3358 70%,#24406b 100%); border-bottom:3px solid #a9814a; padding:26px 30px 22px;}
    .band img{max-width:190px; height:auto; display:block; margin-bottom:14px;}
    .band .kicker{font-family:'Courier New',monospace; font-size:10px; letter-spacing:.14em; color:#cdb27a; margin-bottom:6px;}
    .band .title{font-size:21px; font-weight:600; color:#fff;}
    .meta{padding:18px 30px 4px; display:flex; justify-content:space-between; font-size:11px; color:#68707e; letter-spacing:.04em;}
    .content{padding:6px 30px 26px;}
    .csection{font-family:'Courier New',monospace; font-size:10px; letter-spacing:.1em; color:#68707e; border-bottom:1px solid #e3dccb; padding:16px 0 5px; margin-top:6px;}
    .crow{display:flex; justify-content:space-between; align-items:baseline; padding:10px 0; border-bottom:1px dotted #c9c2ab;}
    .cname{font-size:13.5px; color:#16233d;}
    .cfund{font-family:'Courier New',monospace; font-size:10px; color:#68707e; margin-top:2px;}
    .camt{font-size:14px; font-weight:600; color:#16233d; white-space:nowrap; padding-left:14px;}
    .crow-total{background:#f6f3ec; margin:4px -14px 0; padding:12px 14px; border-radius:6px; border-bottom:none;}
    .crow-total .cname{font-weight:700;}
    .crow-total .camt{color:#a9814a; font-size:16px;}
    .foot{padding:16px 30px 26px; font-size:10.5px; color:#68707e; line-height:1.5; border-top:1px solid #e3dccb;}
    .printbar{max-width:720px; margin:14px auto; text-align:right;}
    .printbar button{background:#16233d; color:#fff; border:none; padding:10px 18px; border-radius:8px; font-size:13px; cursor:pointer;}
    @media print{ .printbar{display:none;} body{background:#fff;} .sheet{box-shadow:none; margin:0; max-width:100%; border-radius:0;} }
  </style></head>
  <body>
    <div class="printbar"><button onclick="window.print()">Imprimir / Guardar como PDF</button></div>
    <div class="sheet">
      <div class="band">
        <img src="data:image/png;base64,${LOGO_DESPACHO_B64}" alt="Expertos Laborales">
        <div class="kicker">— LEY FEDERAL DEL TRABAJO · VIGENTE</div>
        <div class="title">Cálculo de liquidación</div>
      </div>
      <div class="meta"><span>${escapeHTML(k.actor||'')} vs ${escapeHTML(k.demandado||'')}</span><span>${hoy}</span></div>
      <div class="content">${filas}</div>
      <div class="foot">Estimación de apoyo interno del despacho, elaborada con los datos capturados del expediente ${escapeHTML(k.exp||'')}. No constituye una liquidación definitiva ni sustituye la verificación del cálculo exacto conforme al criterio del Tribunal o Centro de Conciliación correspondiente.</div>
    </div>
  </body></html>`;
  const w = window.open('', '_blank');
  if(w){ w.document.write(html); w.document.close(); }
}

let INGRESOS_PERIODO = 'mes_actual';
let INGRESOS_ABOGADO = 'todos';
let INGRESOS_DESDE = '';
let INGRESOS_HASTA = '';

function rangoPeriodo(periodo, desdeCustom, hastaCustom){
  const hoy = new Date(); hoy.setHours(0,0,0,0);
  const y = hoy.getFullYear(), m = hoy.getMonth();
  const pad = n=>String(n).padStart(2,'0');
  if(periodo==='hoy'){
    return {desde: dateToISO(hoy), hasta: dateToISO(hoy)};
  }
  if(periodo==='semana'){
    const d = new Date(hoy); d.setDate(d.getDate()-6);
    return {desde: dateToISO(d), hasta: dateToISO(hoy)};
  }
  if(periodo==='mes_movil'){
    const d = new Date(hoy); d.setDate(d.getDate()-29);
    return {desde: dateToISO(d), hasta: dateToISO(hoy)};
  }
  if(periodo==='mes_actual'){
    return {desde: `${y}-${pad(m+1)}-01`, hasta: dateToISO(new Date(y, m+1, 0))};
  }
  if(periodo==='mes_anterior'){
    const d = new Date(y, m-1, 1);
    return {desde: dateToISO(d), hasta: dateToISO(new Date(d.getFullYear(), d.getMonth()+1, 0))};
  }
  if(periodo==='anio_actual'){
    return {desde: `${y}-01-01`, hasta: `${y}-12-31`};
  }
  if(periodo==='personalizado'){
    return {desde: (desdeCustom ?? INGRESOS_DESDE) || '0000-01-01', hasta: (hastaCustom ?? INGRESOS_HASTA) || '9999-12-31'};
  }
  return {desde:'0000-01-01', hasta:'9999-12-31'}; // 'todo'
}

// Recolecta todos los pagos marcados como cobrados de los asuntos visibles
// para el usuario actual, con referencia al caso al que pertenecen.
function todosLosPagosCobrados(){
  const out = [];
  visibleCases().filter(tieneConvenio).forEach(k=>{
    const meta = getMeta(k.id);
    (meta.pagos||[]).forEach((p,idx)=>{
      if(p.cobrado){
        const fecha = p.fecha_cobro || p.fecha;
        const monto = p.monto && !isNaN(parseFloat(p.monto)) ? parseFloat(p.monto) : null;
        if(fecha) out.push({fecha, monto, k, idx, socioLiquidado: !!p.socio_liquidado});
      }
    });
  });
  return out;
}

function normalizarDemandado(nombre){
  return (nombre||'').trim().replace(/\s+/g,' ').toUpperCase();
}

function demandadosHTML(){
  const list = visibleCases();
  const grupos = {};
  list.forEach(k=>{
    const key = normalizarDemandado(k.demandado);
    if(!key) return;
    if(!grupos[key]) grupos[key] = {nombreOriginal: k.demandado, casos:[], conConvenio:[], domicilio:''};
    grupos[key].casos.push(k);
    if(tieneConvenio(k)) grupos[key].conConvenio.push(k);
    if(!grupos[key].domicilio && k.dom_demandado) grupos[key].domicilio = k.dom_demandado;
  });

  const filas = Object.values(grupos).map(g=>{
    const montos = g.conConvenio.map(k=>montoConvenio(k)).filter(m=>m!=null);
    const totalConvenios = montos.reduce((s,m)=>s+m,0);
    const promedio = montos.length ? totalConvenios/montos.length : null;
    const activos = g.casos.filter(k=>!estaConcluido(k)).length;
    return {...g, totalConvenios, promedio, activos, count: g.casos.length};
  }).sort((a,b)=> b.count - a.count);

  const recurrentes = filas.filter(f=>f.count > 1);

  return `
  <div class="notice" style="margin-bottom:16px;">Agrupa los asuntos por empresa demandada — útil para detectar patrones: quién litiga seguido contra ustedes, cuánto suele pagar en convenio, y con qué frecuencia. Ordenado de la empresa con más asuntos a la que menos.</div>
  <div class="stat-grid" style="grid-template-columns:repeat(3,1fr);">
    <div class="stat-card"><div class="bar"></div><div class="num">${filas.length}</div><div class="label">Empresas demandadas distintas</div></div>
    <div class="stat-card warn"><div class="bar"></div><div class="num">${recurrentes.length}</div><div class="label">Con más de un asunto (recurrentes)</div></div>
    <div class="stat-card ok"><div class="bar"></div><div class="num">${fmtMoney(filas.reduce((s,f)=>s+f.totalConvenios,0))}</div><div class="label">Total histórico en convenios</div></div>
  </div>
  <div class="panel">
    <div class="panel-head"><h3>Empresas demandadas</h3><span class="count">${filas.length}</span></div>
    <div class="panel-body" style="padding:0;">
      <table>
        <thead><tr><th>Empresa</th><th>Asuntos</th><th>Activos</th><th>Con convenio</th><th>Total en convenios</th><th>Promedio por convenio</th></tr></thead>
        <tbody>${filas.map(f=>`
          <tr data-demandado="${escapeHTML(f.nombreOriginal)}">
            <td><strong>${escapeHTML(truncate(f.nombreOriginal,50))}</strong>${f.domicilio? `<div style="font-size:11px; color:var(--gray);">${escapeHTML(truncate(f.domicilio,60))}</div>`:''}</td>
            <td>${f.count===1?'1':`<span class="badge ${f.count>=3?'crit':'warn'}">${f.count}</span>`}</td>
            <td>${f.activos}</td>
            <td>${f.conConvenio.length}</td>
            <td><strong>${fmtMoney(f.totalConvenios)}</strong></td>
            <td>${f.promedio!=null? fmtMoney(f.promedio) : '—'}</td>
          </tr>`).join("") || `<tr><td colspan="6" class="empty">Sin datos suficientes.</td></tr>`}</tbody>
      </table>
    </div>
  </div>
  `;
}

// Seguimiento de qué tan al día está cada socio reportando los pagos de
// sus convenios -- el sistema depende de que el socio mismo capture el
// pago en "Cobros" del expediente, así que esto no verifica si el pago
// ES correcto, solo si falta reportarlo: (a) asuntos con convenio donde
// nunca se registró ni un solo pago, y (b) pagos ya programados cuya
// fecha ya pasó sin que nadie los haya marcado cobrados. Agrupado por
// socio para que se note si es uno en particular el que se atrasa.
function asuntosPagoSinReportarHTML(){
  const hoy = new Date(); hoy.setHours(0,0,0,0);
  const sinPagos = [];
  const vencidos = [];
  visibleCases().filter(tieneConvenio).filter(k=>caseStage(k)!=='pagado').forEach(k=>{
    const meta = getMeta(k.id);
    const pagos = (meta.pagos||[]).filter(p=>p.monto && !isNaN(parseFloat(p.monto)));
    if(!pagos.length){
      // tieneConvenio() detecta la palabra "convenio" en el texto de la
      // nota, que a veces aparece sin que de verdad haya un convenio
      // real (ej. "no llegaron a convenio", "sigue buscando convenio") --
      // exigir también un monto detectado filtra esos falsos positivos,
      // porque un convenio real siempre trae una cifra pactada.
      if(montoConvenio(k)) sinPagos.push(k);
      return;
    }
    pagos.forEach((p,idx)=>{
      if(p.cobrado || !p.fecha) return;
      const f = new Date(p.fecha+'T00:00:00');
      if(isNaN(f.getTime()) || f >= hoy) return;
      const dias = Math.round((hoy - f) / (1000*60*60*24));
      vencidos.push({k, monto: parseFloat(p.monto), fecha: p.fecha, dias});
    });
  });
  vencidos.sort((a,b)=> b.dias - a.dias);
  sinPagos.sort((a,b)=> assignedLawyer(a).localeCompare(assignedLawyer(b)));

  return `
  <div class="panel">
    <div class="panel-head"><h3>Asuntos con pago sin reportar</h3><span class="count">${sinPagos.length + vencidos.length}</span></div>
    <div class="panel-body" style="padding:16px 20px;">
      <div class="notice" style="margin:0;">No verifica si lo que reporta el socio es correcto -- solo detecta cuando falta reportar algo: convenios sin ningún pago capturado, y pagos programados cuya fecha ya pasó sin marcarse cobrados.</div>
    </div>
    <div class="panel-body" style="padding:0 20px 8px;">
      <h4 style="margin:12px 0 6px; font-size:13px; color:var(--gray);">Convenios sin ningún pago registrado (${sinPagos.length})</h4>
    </div>
    <div class="panel-body" style="padding:0;">
      <table><thead><tr><th>Actor</th><th>Demandado</th><th>Monto convenio</th><th>Socio</th></tr></thead>
      <tbody>${sinPagos.map(k=>`
        <tr data-id="${k.id}">
          <td>${escapeHTML(k.actor)}</td>
          <td>${escapeHTML(truncate(k.demandado,34))}</td>
          <td><strong>${fmtMoney(montoConvenio(k))}</strong></td>
          <td class="abogado-tag">${escapeHTML(assignedLawyer(k))}</td>
        </tr>`).join("") || `<tr><td colspan="4" class="empty">Sin pendientes de este tipo.</td></tr>`}</tbody></table>
    </div>
    <div class="panel-body" style="padding:0 20px 8px;">
      <h4 style="margin:16px 0 6px; font-size:13px; color:var(--gray);">Pagos vencidos sin marcar cobrado (${vencidos.length})</h4>
    </div>
    <div class="panel-body" style="padding:0;">
      <table><thead><tr><th>Actor</th><th>Demandado</th><th>Monto</th><th>Fecha programada</th><th>Días de atraso</th><th>Socio</th></tr></thead>
      <tbody>${vencidos.map(v=>`
        <tr data-id="${v.k.id}">
          <td>${escapeHTML(v.k.actor)}</td>
          <td>${escapeHTML(truncate(v.k.demandado,34))}</td>
          <td><strong>${fmtMoney(v.monto)}</strong></td>
          <td>${fmtDate(v.fecha)}</td>
          <td style="color:${v.dias>14?'var(--danger, #b3261e)':'var(--warn, #b8860b)'}; font-weight:600;">${v.dias} día${v.dias===1?'':'s'}</td>
          <td class="abogado-tag">${escapeHTML(assignedLawyer(v.k))}</td>
        </tr>`).join("") || `<tr><td colspan="6" class="empty">Sin pendientes de este tipo.</td></tr>`}</tbody></table>
    </div>
  </div>
  `;
}

// (11-dic-2026, pedido del Lic.) "Ventas por día" arriba de Ingresos por periodo:
// asesorías $499, documentos $49 y cursos pagados por día (una barra por producto),
// cuántos apartaron horario y qué % pagó. Solo Administrador. Datos: api/ventas_por_dia.php.
let VPD = {rango:'mes', desde:'', hasta:'', data:null, cargando:false, error:null, clave:''};
function vpdFechaLocal(d){ return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0'); }
function vpdRango(){
  const hoy = new Date();
  if(VPD.rango==='7'){ const d = new Date(hoy); d.setDate(d.getDate()-6); return {desde:vpdFechaLocal(d), hasta:vpdFechaLocal(hoy)}; }
  if(VPD.rango==='anterior'){ const a = new Date(hoy.getFullYear(), hoy.getMonth()-1, 1), b = new Date(hoy.getFullYear(), hoy.getMonth(), 0); return {desde:vpdFechaLocal(a), hasta:vpdFechaLocal(b)}; }
  if(VPD.rango==='personalizado' && VPD.desde && VPD.hasta) return {desde:VPD.desde, hasta:VPD.hasta};
  return {desde:vpdFechaLocal(new Date(hoy.getFullYear(), hoy.getMonth(), 1)), hasta:vpdFechaLocal(hoy)};
}
async function vpdCargar(){
  const r = vpdRango(), clave = r.desde+'|'+r.hasta;
  if(VPD.cargando || (VPD.clave===clave && VPD.data)) return;
  VPD.cargando = true; VPD.error = null; VPD.clave = clave;
  try{ VPD.data = await api('GET', 'ventas_por_dia.php?desde='+encodeURIComponent(r.desde)+'&hasta='+encodeURIComponent(r.hasta)); }
  catch(e){ VPD.data = null; VPD.error = (e && e.message) || 'No se pudo cargar.'; }
  VPD.cargando = false;
  if(VIEW==='ingresos') renderViewBody();
}
const VPD_DIAS = ['Dom','Lun','Mar','Mié','Jue','Vie','Sáb'];
const VPD_MESES = ['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic'];
const VPD_COL = ['#257de0','#f47230','#00b894'], VPD_NOM = ['Asesorías','Documentos','Cursos'], VPD_KEY = ['asesorias','documentos','cursos'];
function vpdPesos(n){ return '$' + Math.round(n||0).toLocaleString('es-MX'); }
function vpdDia(f, conMes){ const d = new Date(f+'T12:00:00'); return VPD_DIAS[d.getDay()]+' '+d.getDate()+(conMes?' '+VPD_MESES[d.getMonth()]:''); }
function vpdPct(p, a){
  if(!a) return '<span class="vpd-pct">—</span>';
  const v = p/a, c = v>=.3 ? 'ok' : (v>=.2 ? 'mid' : 'bajo');
  return `<span class="vpd-pct ${c}">${Math.round(v*100)}%</span>`;
}
function ventasPorDiaHTML(){
  const r = vpdRango();
  if(!VPD.data || VPD.clave !== r.desde+'|'+r.hasta) setTimeout(vpdCargar, 0);
  const chips = [['7','Últimos 7 días'],['mes','Este mes'],['anterior','Mes anterior'],['personalizado','Personalizado']];
  const css = `<style>
  .vpd-tiles{display:grid;grid-template-columns:repeat(5,1fr);gap:12px;padding:16px 18px}
  .vpd-tile{border:1px solid var(--border);border-radius:12px;padding:11px 13px;background:linear-gradient(180deg,#fff,#fbf9f4)}
  .vpd-tile .l{font-size:11px;color:var(--gray);text-transform:uppercase;letter-spacing:.04em}
  .vpd-tile .v{font-family:var(--serif);font-size:24px;margin-top:3px}
  .vpd-tile .d{font-size:12px;color:var(--gray);margin-top:2px}
  .vpd-tile.hero{background:var(--ink);color:#fff;border-color:var(--ink)} .vpd-tile.hero .l,.vpd-tile.hero .d{color:var(--brass-light)}
  .vpd-legend{display:flex;flex-wrap:wrap;gap:14px;font-size:12px;padding:0 18px 4px}
  .vpd-legend i{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:6px;vertical-align:-1px}
  .vpd-chart{position:relative;padding:2px 18px 6px} .vpd-chart svg text{font-family:var(--sans);font-size:11px;fill:var(--gray)}
  .vpd-tip{position:absolute;pointer-events:none;background:var(--ink);color:#fff;border-radius:8px;padding:8px 10px;font-size:12px;line-height:1.5;opacity:0;white-space:nowrap;z-index:5}
  .vpd-tip i{display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:6px}
  .vpd-table td.n,.vpd-table th.n{text-align:right;font-variant-numeric:tabular-nums}
  .vpd-table td:first-child{white-space:nowrap} .vpd-table tr.hoy td{background:#fdf8ec;font-weight:600} .vpd-table tr.cero td{color:#b0b5bf}
  .vpd-table tr.tot td{background:var(--parchment);font-weight:700}
  .vpd-cnt{color:var(--gray);font-size:11.5px;margin-right:3px}
  .vpd-bar{display:inline-block;height:8px;border-radius:4px;background:var(--brass);opacity:.75;vertical-align:middle;margin-left:8px}
  .vpd-pct{display:inline-block;border-radius:999px;padding:1px 7px;font-size:11px;font-weight:600;margin-left:4px}
  .vpd-pct.ok{background:var(--green-bg);color:var(--green)} .vpd-pct.mid{background:var(--amber-bg);color:#8a5a12} .vpd-pct.bajo{background:var(--red-bg);color:var(--red)}
  .vpd-scroll{overflow-x:auto}
  @media (max-width:900px){ .vpd-tiles{grid-template-columns:repeat(2,1fr)} .vpd-chart{overflow-x:auto} .vpd-chart svg{min-width:680px} .vpd-table{min-width:640px} }
  </style>`;
  const head = `<div class="panel-head" style="flex-wrap:wrap;gap:10px;">
      <div><h3>📈 Ventas por día</h3><div style="color:var(--gray);font-size:12px;margin-top:2px;">Asesorías, documentos y cursos pagados · ${vpdDia(r.desde,true)} al ${vpdDia(r.hasta,true)}</div></div>
      <div class="filters" style="margin:0;">${chips.map(([v,l])=>`<div class="chip vpd-chip ${VPD.rango===v?'active':''}" data-vpd="${v}">${l}</div>`).join('')}</div>
    </div>
    ${VPD.rango==='personalizado' ? `<div style="display:flex;gap:10px;align-items:end;padding:10px 18px 0;">
      <div class="field" style="margin:0;"><label>Desde</label><input type="date" id="vpdDesde" value="${VPD.desde||r.desde}"></div>
      <div class="field" style="margin:0;"><label>Hasta</label><input type="date" id="vpdHasta" value="${VPD.hasta||r.hasta}"></div>
      <button class="btn" id="vpdAplicar">Aplicar</button><span style="color:var(--gray);font-size:11.5px;">Máximo 3 meses.</span></div>` : ''}`;
  if(!VPD.data || VPD.clave !== r.desde+'|'+r.hasta){
    return `${css}<div class="panel">${head}<div class="panel-body"><div class="empty">${VPD.error ? 'No se pudo cargar: '+escapeHTML(VPD.error) : 'Cargando ventas…'}</div></div></div>`;
  }
  const hoyF = VPD.data.hoy;
  const rows = (VPD.data.dias||[]).map(d=>{
    const q = VPD_KEY.map(k=>d[k].n), m = VPD_KEY.map(k=>d[k].total);
    return {f:d.fecha, live:d.live, ap:d.apartaron, q, m, t:m[0]+m[1]+m[2]};
  });
  const n = rows.length || 1;
  const tot = rows.reduce((s,x)=>s+x.t,0), totQ = [0,1,2].map(k=>rows.reduce((s,x)=>s+x.q[k],0)), totM = [0,1,2].map(k=>rows.reduce((s,x)=>s+x.m[k],0));
  const AP = rows.reduce((s,x)=>s+x.ap,0), PG = totQ[0];
  const maxT = Math.max(0, ...rows.map(x=>x.t)), best = rows.find(x=>x.t===maxT && maxT>0);
  const hoyR = rows.find(x=>x.f===hoyF), prom = tot/n;
  const tiles = `<div class="vpd-tiles">
    <div class="vpd-tile hero"><div class="l">Vendido en el periodo</div><div class="v">${vpdPesos(tot)}</div><div class="d">${totQ[0]} asesorías · ${totQ[1]} doc. · ${totQ[2]} cursos</div></div>
    <div class="vpd-tile"><div class="l">Promedio por día</div><div class="v">${vpdPesos(prom)}</div><div class="d">${rows.length} día${rows.length===1?'':'s'}</div></div>
    <div class="vpd-tile"><div class="l">Mejor día</div><div class="v">${best?vpdPesos(best.t):'—'}</div><div class="d">${best?vpdDia(best.f,true)+(best.live?' · 🎥 live':''):'sin ventas'}</div></div>
    <div class="vpd-tile"><div class="l">Apartaron → pagaron</div><div class="v">${AP?Math.round(PG/AP*100)+'%':'—'}</div><div class="d">${AP} apartaron · ${PG} pagaron</div></div>
    <div class="vpd-tile"><div class="l">Hoy</div><div class="v">${hoyR?vpdPesos(hoyR.t):'—'}</div><div class="d">${hoyR ? (hoyR.t>=prom?'<span style="color:var(--green)">▲</span> arriba del promedio':'<span style="color:var(--red)">▼</span> abajo del promedio') : 'fuera del periodo'}</div></div>
  </div>`;
  // gráfica: una barra por producto, en pesos
  const W = 940, H = 240, L = 54, B = 26, T = 16, bw = (W-L-10)/n;
  const mx = Math.max(1, ...rows.flatMap(x=>x.m)), paso = mx>4000 ? 1000 : 500, yTop = Math.ceil(mx/paso)*paso;
  const y = v => H-B-(v/yTop)*(H-B-T);
  const cada = n>45 ? 7 : (n>16 ? 2 : 1); // cuántas etiquetas de día se muestran
  const hoyIdx = rows.findIndex(x=>x.f===hoyF);
  let s = `<svg width="100%" viewBox="0 0 ${W} ${H}" role="img" aria-label="Ventas por día">`;
  for(let g=0; g<=yTop; g+=paso) s += `<line x1="${L}" x2="${W-10}" y1="${y(g)}" y2="${y(g)}" stroke="#efe9dc"/><text x="${L-8}" y="${y(g)+4}" text-anchor="end">${vpdPesos(g)}</text>`;
  rows.forEach((x,i)=>{
    const bwi = Math.max(2, bw*.22), gap = n>16 ? 1 : 2, x0 = L+i*bw+(bw-3*bwi-2*gap)/2;
    if(i%2) s += `<rect x="${L+i*bw}" y="${T}" width="${bw}" height="${H-B-T}" fill="#faf7f0"/>`;
    x.m.forEach((m,k)=>{
      if(!m) return;
      const bx = x0+k*(bwi+gap), yy = y(m), r4 = Math.min(4, bwi/2, (H-B-yy)/2);
      s += `<path d="M${bx},${H-B} V${yy+r4} q0,-${r4} ${r4},-${r4} H${bx+bwi-r4} q${r4},0 ${r4},${r4} V${H-B}Z" fill="${VPD_COL[k]}"/>`;
      if(n<=16) s += `<text x="${bx+bwi/2}" y="${yy-5}" text-anchor="middle" style="fill:var(--ink);font-size:10.5px;font-weight:600">${x.q[k]}</text>`;
    });
    if(x.f===hoyF || (i%cada===0 && (hoyIdx<0 || Math.abs(i-hoyIdx)>=cada || cada===1))) s += `<text x="${L+i*bw+bw/2}" y="${H-8}" text-anchor="middle"${x.f===hoyF?' style="fill:var(--ink);font-weight:700"':''}>${vpdDia(x.f,false)}${x.live?' 🎥':''}</text>`;
    s += `<rect class="vpd-hit" data-i="${i}" x="${L+i*bw}" y="${T}" width="${bw}" height="${H-B-T}" fill="transparent"/>`;
  });
  s += '</svg>';
  const cell = (q,m) => q ? `<span class="vpd-cnt">${q} ·</span>${vpdPesos(m)}` : '—';
  const filas = [...rows].reverse().map(x=>`<tr class="${x.f===hoyF?'hoy':''}${x.t||x.ap?'':' cero'}">
      <td>${vpdDia(x.f,true)}${x.f===hoyF?' (hoy)':''}${x.live?' 🎥':''}</td>
      ${[0,1,2].map(k=>`<td class="n">${cell(x.q[k],x.m[k])}</td>`).join('')}
      <td class="n">${x.ap||'—'}</td><td class="n">${x.q[0]} ${vpdPct(x.q[0],x.ap)}</td>
      <td class="n"><strong>${vpdPesos(x.t)}</strong><span class="vpd-bar" style="width:${maxT?Math.round(x.t/maxT*70):0}px"></span></td></tr>`).join('');
  window.VPD_ROWS = rows;
  return `${css}<div class="panel">${head}
    ${tiles}
    <div class="vpd-legend">${[0,1,2].map(k=>`<span><i style="background:${VPD_COL[k]}"></i>${VPD_NOM[k]}${k===0?' $499':(k===1?' $49':' $299')}</span>`).join('')}<span>🎥 día de live</span>
      <span style="color:var(--gray)">${n<=16?'El número arriba de cada barra es cuántas se vendieron; ':''}pasa el mouse por un día para ver los pesos.</span></div>
    <div class="vpd-chart" id="vpdChart">${s}<div class="vpd-tip" id="vpdTip"></div></div>
    <div class="panel-body vpd-scroll" style="padding:0;"><table class="vpd-table"><thead><tr><th>Día</th><th class="n">Asesorías</th><th class="n">Documentos</th><th class="n">Cursos</th><th class="n">Apartaron</th><th class="n">Pagaron</th><th class="n">Total del día</th></tr></thead>
    <tbody>${filas}<tr class="tot"><td>Total</td>${[0,1,2].map(k=>`<td class="n">${cell(totQ[k],totM[k])}</td>`).join('')}<td class="n">${AP}</td><td class="n">${PG} ${vpdPct(PG,AP)}</td><td class="n">${vpdPesos(tot)}</td></tr></tbody></table>
    <div style="padding:8px 14px 12px;color:var(--gray);font-size:11.5px;">"Pagaron" = asesorías pagadas ese día; el % es contra los que apartaron ese mismo día (verde 30% o más, amarillo 20-29%, rojo menos de 20%). 🎥 = día con live capturado en el Embudo.</div></div>
  </div>`;
}
function vpdBind(){
  document.querySelectorAll('.vpd-chip').forEach(el=>el.addEventListener('click', ()=>{
    VPD.rango = el.dataset.vpd; VPD.data = null; renderViewBody();
  }));
  const ap = document.getElementById('vpdAplicar');
  if(ap) ap.addEventListener('click', ()=>{
    VPD.desde = document.getElementById('vpdDesde').value; VPD.hasta = document.getElementById('vpdHasta').value;
    VPD.data = null; renderViewBody();
  });
  const ch = document.getElementById('vpdChart'), tip = document.getElementById('vpdTip');
  if(ch && tip) ch.querySelectorAll('.vpd-hit').forEach(h=>{
    const mostrar = e=>{
      const x = (window.VPD_ROWS||[])[h.dataset.i]; if(!x) return;
      const b = ch.getBoundingClientRect(), cx = (e.touches?e.touches[0].clientX:e.clientX), cy = (e.touches?e.touches[0].clientY:e.clientY);
      tip.innerHTML = `<b>${vpdDia(x.f,true)}${x.live?' · 🎥 live':''}</b><br>` + [0,1,2].map(k=>`<i style="background:${VPD_COL[k]}"></i>${VPD_NOM[k]}: ${x.q[k]} · ${vpdPesos(x.m[k])}`).join('<br>') + `<br>Apartaron: ${x.ap}<br><b>Total ${vpdPesos(x.t)}</b>`;
      let left = cx-b.left+14; if(left > b.width-200) left = cx-b.left-200;
      tip.style.left = left+'px'; tip.style.top = Math.max(0, cy-b.top-30)+'px'; tip.style.opacity = 1;
    };
    h.addEventListener('mousemove', mostrar); h.addEventListener('touchstart', mostrar, {passive:true});
    h.addEventListener('mouseleave', ()=>{ tip.style.opacity = 0; });
  });
}

function ingresosHTML(){
  const rango = rangoPeriodo(INGRESOS_PERIODO);
  const isAdmin = CURRENT_USER.role === 'Administrador';
  let todos = todosLosPagosCobrados();
  if(isAdmin && INGRESOS_ABOGADO !== 'todos'){
    todos = todos.filter(p => assignedLawyers(p.k).includes(INGRESOS_ABOGADO));
  }
  const enPeriodo = todos.filter(p => p.fecha >= rango.desde && p.fecha <= rango.hasta).sort((a,b)=> b.fecha.localeCompare(a.fecha));

  const totalPeriodo = enPeriodo.reduce((s,p)=> s + (p.monto||0), 0);
  const conMontoCount = enPeriodo.filter(p=>p.monto!=null).length;
  const sinMontoCount = enPeriodo.length - conMontoCount;

  // desglose mensual de todo el historico, para ver tendencia
  const porMes = {};
  todos.forEach(p=>{
    const ym = p.fecha.slice(0,7);
    porMes[ym] = (porMes[ym]||0) + (p.monto||0);
  });
  const mesesOrdenados = Object.keys(porMes).sort().reverse();

  const chips = [
    ['mes_actual','Este mes'], ['mes_anterior','Mes anterior'], ['anio_actual','Este año'],
    ['todo','Todo el histórico'], ['personalizado','Personalizado']
  ];

  return `
  ${isAdmin ? ventasPorDiaHTML() : ''}
  <div class="filters" style="margin-bottom:16px; display:flex; justify-content:space-between; flex-wrap:wrap; gap:12px;">
    <div class="filters" style="margin:0;">
      ${chips.map(([v,label])=>`<div class="chip ${INGRESOS_PERIODO===v?'active':''}" data-periodo="${v}">${label}</div>`).join("")}
    </div>
    ${isAdmin ? `
    <div class="field" style="margin:0; min-width:220px;">
      <label>Socio</label>
      <select id="ingresosAbogadoSelect" style="width:100%; padding:8px 10px; border:1px solid var(--border); border-radius:8px; background:var(--parchment); font-size:12.5px;">
        <option value="todos" ${INGRESOS_ABOGADO==='todos'?'selected':''}>Todos los socios</option>
        ${EQUIPO.map(u=>`<option value="${escapeHTML(u.name)}" ${INGRESOS_ABOGADO===u.name?'selected':''}>${escapeHTML(u.name)}</option>`).join("")}
      </select>
    </div>` : ''}
  </div>
  ${INGRESOS_PERIODO==='personalizado' ? `
  <div style="display:flex; gap:12px; align-items:end; margin-bottom:16px;">
    <div class="field"><label>Desde</label><input type="date" id="ingresosDesde" value="${INGRESOS_DESDE}"></div>
    <div class="field"><label>Hasta</label><input type="date" id="ingresosHasta" value="${INGRESOS_HASTA}"></div>
    <button class="btn" id="aplicarPeriodoBtn">Aplicar</button>
  </div>` : ''}

  <div class="stat-grid" style="grid-template-columns:repeat(3,1fr);">
    <div class="stat-card ok"><div class="bar"></div><div class="num">${fmtMoney(totalPeriodo)}</div><div class="label">Cobrado en el periodo${isAdmin && INGRESOS_ABOGADO!=='todos'? ' por '+escapeHTML(INGRESOS_ABOGADO):''} (${fmtDate(rango.desde)} – ${fmtDate(rango.hasta)})</div></div>
    <div class="stat-card"><div class="bar"></div><div class="num">${enPeriodo.length}</div><div class="label">Pagos cobrados en el periodo</div></div>
    <div class="stat-card"><div class="bar" style="background:var(--brass);"></div><div class="num">${fmtMoney(totalPeriodo*HONORARIO_PCT)}</div><div class="label">Honorario del despacho (30%)</div></div>
  </div>
  ${(()=>{
    // Cuánto del honorario le toca a cada quien, y de la parte de Rubén
    // (60%), cuánto ya liquidó el socio vs. cuánto sigue pendiente de
    // que te pague -- se marca pago por pago en la tabla de abajo
    // ("¿Socio ya me pagó?").
    const honorarioTotal = totalPeriodo * HONORARIO_PCT;
    const socioTotal = honorarioTotal * HONORARIO_SOCIO_PCT;
    const despachoTotal = honorarioTotal * HONORARIO_RUBEN_PCT;
    const despachoLiquidado = enPeriodo.filter(p=>p.socioLiquidado).reduce((s,p)=> s + (p.monto||0)*HONORARIO_PCT*HONORARIO_RUBEN_PCT, 0);
    const despachoPendiente = despachoTotal - despachoLiquidado;
    return `
    <div class="stat-grid" style="grid-template-columns:repeat(4,1fr); margin-top:12px;">
      <div class="stat-card"><div class="bar"></div><div class="num">${fmtMoney(socioTotal)}</div><div class="label">Total socio (40% del honorario)</div></div>
      <div class="stat-card"><div class="bar" style="background:var(--brass);"></div><div class="num">${fmtMoney(despachoTotal)}</div><div class="label">Total despacho (60% del honorario)</div></div>
      <div class="stat-card ok"><div class="bar"></div><div class="num">${fmtMoney(despachoLiquidado)}</div><div class="label">Despacho ya liquidado por el socio</div></div>
      <div class="stat-card ${despachoPendiente>0?'warn':''}"><div class="bar"></div><div class="num">${fmtMoney(despachoPendiente)}</div><div class="label">Despacho pendiente de cobrar al socio</div></div>
    </div>`;
  })()}
  ${sinMontoCount ? `<div class="notice" style="margin-top:16px;">${sinMontoCount} pago(s) cobrado(s) en este periodo no tienen un monto capturado y no se incluyen en el total. Captúralos en la pestaña "Cobros" de cada expediente para que el resumen sea exacto.</div>` : ''}

  <div class="panel">
    <div class="panel-head"><h3>Cobrado por socio en el periodo</h3><span class="count">${fmtDate(rango.desde)} – ${fmtDate(rango.hasta)}</span></div>
    <div class="panel-body" style="padding:0;">
      <table><thead><tr><th>Socio</th><th>Pagos cobrados</th><th>Total cobrado</th><th>Honorario (30%)</th><th>Socio (40%)</th><th>Despacho (60%)</th><th>% del total del periodo</th></tr></thead>
      <tbody>${(()=>{
        const porAbogado = {};
        enPeriodo.forEach(p=>{
          const nombre = assignedLawyer(p.k);
          if(!porAbogado[nombre]) porAbogado[nombre] = {total:0, count:0};
          porAbogado[nombre].total += (p.monto||0);
          porAbogado[nombre].count += 1;
        });
        const nombres = Object.keys(porAbogado).sort((a,b)=> porAbogado[b].total - porAbogado[a].total);
        if(!nombres.length) return `<tr><td colspan="7" class="empty">Sin cobros en este periodo.</td></tr>`;
        return nombres.map(n=>{
          const d = porAbogado[n];
          const pct = totalPeriodo>0 ? (d.total/totalPeriodo*100) : 0;
          const honorario = d.total*HONORARIO_PCT;
          return `<tr><td><strong>${escapeHTML(n)}</strong></td><td>${d.count}</td><td style="font-weight:700;">${fmtMoney(d.total)}</td><td style="color:var(--brass);">${fmtMoney(honorario)}</td><td>${fmtMoney(honorario*HONORARIO_SOCIO_PCT)}</td><td>${fmtMoney(honorario*HONORARIO_RUBEN_PCT)}</td><td>${pct.toFixed(1)}%</td></tr>`;
        }).join("");
      })()}</tbody></table>
    </div>
  </div>

  <div class="panel">
    <div class="panel-head"><h3>Detalle de pagos cobrados en el periodo</h3><span class="count">${enPeriodo.length}</span></div>
    <div class="panel-body" style="padding:0;">
      <table><thead><tr><th>Fecha de cobro</th><th>Actor</th><th>Demandado</th><th>Monto</th><th>Honorario (30%)</th><th>Socio (40%)</th><th>Despacho (60%)</th><th>Socio</th><th>¿Socio ya me pagó?</th></tr></thead>
      <tbody>${enPeriodo.map(p=>{
        const honorario = p.monto!=null ? p.monto*HONORARIO_PCT : null;
        return `
        <tr data-id="${p.k.id}">
          <td>${fmtDate(p.fecha)}</td>
          <td>${escapeHTML(p.k.actor)}</td>
          <td>${escapeHTML(truncate(p.k.demandado,34))}</td>
          <td><strong>${p.monto!=null? fmtMoney(p.monto) : 'sin monto capturado'}</strong></td>
          <td style="color:var(--brass); font-weight:600;">${honorario!=null? fmtMoney(honorario) : '—'}</td>
          <td>${honorario!=null? fmtMoney(honorario*HONORARIO_SOCIO_PCT) : '—'}</td>
          <td>${honorario!=null? fmtMoney(honorario*HONORARIO_RUBEN_PCT) : '—'}</td>
          <td class="abogado-tag">${escapeHTML(assignedLawyer(p.k))}</td>
          <td><label style="display:flex; align-items:center; gap:6px; cursor:pointer;" onclick="event.stopPropagation();">
            <input type="checkbox" class="socio-liquidado-check" data-kid="${p.k.id}" data-idx="${p.idx}" ${p.socioLiquidado?'checked':''}>
            ${p.socioLiquidado ? '<span style="color:var(--ok, #2e7d32); font-weight:600;">Sí</span>' : '<span style="color:var(--gray);">No</span>'}
          </label></td>
        </tr>`;}).join("") || `<tr><td colspan="9" class="empty">Sin pagos cobrados en este periodo.</td></tr>`}</tbody></table>
    </div>
  </div>

  ${isAdmin ? asuntosPagoSinReportarHTML() : ''}

  <div class="panel">
    <div class="panel-head"><h3>Resumen mensual (histórico completo)</h3><span class="count">${mesesOrdenados.length} mes(es)</span></div>
    <div class="panel-body" style="padding:0;">
      <table><thead><tr><th>Mes</th><th>Total cobrado</th><th>Honorario (30%)</th><th>Socio (40%)</th><th>Despacho (60%)</th></tr></thead>
      <tbody>${mesesOrdenados.map(ym=>{
        const [y,m] = ym.split('-');
        const nombreMes = MESES_ES[parseInt(m)-1];
        const honorario = porMes[ym]*HONORARIO_PCT;
        return `<tr><td>${capitalize(nombreMes)} ${y}</td><td><strong>${fmtMoney(porMes[ym])}</strong></td><td style="color:var(--brass);">${fmtMoney(honorario)}</td><td>${fmtMoney(honorario*HONORARIO_SOCIO_PCT)}</td><td>${fmtMoney(honorario*HONORARIO_RUBEN_PCT)}</td></tr>`;
      }).join("") || `<tr><td colspan="5" class="empty">Sin cobros registrados todavía.</td></tr>`}</tbody></table>
    </div>
  </div>

  ${(()=>{
    // Concentrado de TODO lo que vende el robot (asesorías + cursos +
    // documento de cálculo) en un solo total por mes, en vez de tener que
    // sumar a mano los 3 paneles de abajo. Se arma aquí mismo con los
    // datos que ya están cargados (ASESORIAS_POR_MES, CURSOS_POR_MES,
    // DOCUMENTOS_POR_MES), sin pedir nada nuevo al servidor.
    const porMesBot = {};
    (ASESORIAS_POR_MES||[]).forEach(m=>{
      if(!porMesBot[m.mes]) porMesBot[m.mes] = {asesorias:0, cursos:0, documentos:0, total:0};
      porMesBot[m.mes].asesorias = m.total; porMesBot[m.mes].total += m.total;
    });
    (CURSOS_POR_MES||[]).forEach(m=>{
      if(!porMesBot[m.mes]) porMesBot[m.mes] = {asesorias:0, cursos:0, documentos:0, total:0};
      porMesBot[m.mes].cursos = m.total; porMesBot[m.mes].total += m.total;
    });
    (DOCUMENTOS_POR_MES||[]).forEach(m=>{
      if(!porMesBot[m.mes]) porMesBot[m.mes] = {asesorias:0, cursos:0, documentos:0, total:0};
      porMesBot[m.mes].documentos = m.total; porMesBot[m.mes].total += m.total;
    });
    const mesesBot = Object.keys(porMesBot).sort((a,b)=>b.localeCompare(a));
    const totalGeneralBot = mesesBot.reduce((s,ym)=>s+porMesBot[ym].total,0);
    return `
  <div class="panel">
    <div class="panel-head"><h3>Total vendido por el robot por mes</h3><span class="count">${mesesBot.length} mes(es)</span></div>
    <div class="panel-body" style="padding:16px 20px 0;">
      <div class="notice" style="margin-bottom:16px;">Suma asesorías + cursos + documento de cálculo, todo lo que el bot de WhatsApp vendió -- el desglose por concepto sigue abajo si lo necesitas.</div>
      <div class="stat-grid" style="grid-template-columns:repeat(1,1fr); margin-bottom:16px;">
        <div class="stat-card ok"><div class="bar"></div><div class="num">${fmtMoney(totalGeneralBot)}</div><div class="label">Total vendido por el robot (histórico)</div></div>
      </div>
    </div>
    <div class="panel-body" style="padding:0;">
      <table><thead><tr><th>Mes</th><th>Asesorías</th><th>Cursos</th><th>Documentos</th><th>Total</th></tr></thead>
      <tbody>${mesesBot.map(ym=>{
        const [y,m] = ym.split('-');
        const nombreMes = MESES_ES[parseInt(m)-1];
        const d = porMesBot[ym];
        return `<tr>
          <td>${capitalize(nombreMes)} ${y}</td>
          <td>${fmtMoney(d.asesorias)}</td>
          <td>${fmtMoney(d.cursos)}</td>
          <td>${fmtMoney(d.documentos)}</td>
          <td><strong>${fmtMoney(d.total)}</strong></td>
        </tr>`;
      }).join("") || `<tr><td colspan="5" class="empty">Sin ventas todavía.</td></tr>`}</tbody></table>
    </div>
  </div>
  `;
  })()}

  ${(()=>{
    const totalVendidasHist = ASESORIAS_POR_MES.reduce((s,m)=>s+m.vendidas,0);
    const totalGanadoHist = ASESORIAS_POR_MES.reduce((s,m)=>s+m.total,0);
    return `
  <div class="panel">
    <div class="panel-head"><h3>Asesorías de pago vendidas por mes</h3><span class="count">${ASESORIAS_POR_MES.length} mes(es)</span></div>
    <div class="panel-body" style="padding:16px 20px 0;">
      <div class="stat-grid" style="grid-template-columns:repeat(2,1fr); margin-bottom:16px;">
        <div class="stat-card"><div class="bar"></div><div class="num">${totalVendidasHist}</div><div class="label">Asesorías vendidas en total</div></div>
        <div class="stat-card ok"><div class="bar"></div><div class="num">${fmtMoney(totalGanadoHist)}</div><div class="label">Total ganado (la asesoría es servicio directo, no hay reparto)</div></div>
      </div>
    </div>
    <div class="panel-body" style="padding:0;">
      <table><thead><tr><th>Mes</th><th>Vendidas</th><th>Ganado</th><th></th></tr></thead>
      <tbody>${ASESORIAS_POR_MES.map(m=>{
        const [y,mm] = m.mes.split('-');
        const nombreMes = MESES_ES[parseInt(mm)-1];
        const abierto = ASESORIA_MES_ABIERTO === m.mes;
        const fila = `<tr data-asesoria-mes-toggle="${m.mes}" style="cursor:pointer;">
          <td>${capitalize(nombreMes)} ${y}</td><td>${m.vendidas}</td><td><strong>${fmtMoney(m.total)}</strong></td>
          <td style="color:var(--gray); font-size:11px; white-space:nowrap;">${abierto ? 'Ocultar ▲' : 'Ver desglose ▼'}</td>
        </tr>`;
        const detalle = abierto ? `<tr><td colspan="4" style="padding:0;">
          <table style="width:100%; background:var(--parchment);"><tbody>
            ${(m.por_monto||[]).map(pm=>`<tr>
              <td style="padding-left:36px; color:var(--gray);">a ${fmtMoney(pm.monto)} c/u</td>
              <td>${pm.vendidas}</td>
              <td><strong>${fmtMoney(pm.total)}</strong></td>
              <td></td>
            </tr>`).join("")}
          </tbody></table>
        </td></tr>` : "";
        return fila + detalle;
      }).join("") || `<tr><td colspan="4" class="empty">Sin asesorías vendidas todavía.</td></tr>`}</tbody></table>
    </div>
  </div>
  `;
  })()}

  ${(()=>{
    const totalVendidosHist = CURSOS_POR_MES.reduce((s,m)=>s+m.vendidos,0);
    const totalGanadoHist = CURSOS_POR_MES.reduce((s,m)=>s+m.total,0);
    return `
  <div class="panel">
    <div class="panel-head"><h3>Cursos vendidos por mes</h3><span class="count">${CURSOS_POR_MES.length} mes(es)</span></div>
    <div class="panel-body" style="padding:16px 20px 0;">
      <div class="notice" style="margin-bottom:16px;">Solo cuenta las compras hechas desde el bot de WhatsApp (Nuevo Procedimiento Laboral Mexicano, El Juicio de Amparo, Actas Administrativas Laborales) — no incluye ventas hechas directo en la página vieja de expertoslaborales.com/cursos, esas no dejan registro aquí.</div>
      <div class="stat-grid" style="grid-template-columns:repeat(2,1fr); margin-bottom:16px;">
        <div class="stat-card"><div class="bar"></div><div class="num">${totalVendidosHist}</div><div class="label">Cursos vendidos en total (por el bot)</div></div>
        <div class="stat-card ok"><div class="bar"></div><div class="num">${fmtMoney(totalGanadoHist)}</div><div class="label">Total ganado</div></div>
      </div>
    </div>
    <div class="panel-body" style="padding:0;">
      <table><thead><tr><th>Mes</th><th>Vendidos</th><th>Ganado</th><th></th></tr></thead>
      <tbody>${CURSOS_POR_MES.map(m=>{
        const [y,mm] = m.mes.split('-');
        const nombreMes = MESES_ES[parseInt(mm)-1];
        const abierto = CURSO_MES_ABIERTO === m.mes;
        const fila = `<tr data-curso-mes-toggle="${m.mes}" style="cursor:pointer;">
          <td>${capitalize(nombreMes)} ${y}</td><td>${m.vendidos}</td><td><strong>${fmtMoney(m.total)}</strong></td>
          <td style="color:var(--gray); font-size:11px; white-space:nowrap;">${abierto ? 'Ocultar ▲' : 'Ver desglose ▼'}</td>
        </tr>`;
        const detalle = abierto ? `<tr><td colspan="4" style="padding:0;">
          <table style="width:100%; background:var(--parchment);"><tbody>
            ${(m.cursos||[]).map(c=>`<tr>
              <td style="padding-left:36px; color:var(--gray);">${escapeHTML(c.titulo)}</td>
              <td>${c.vendidos}</td>
              <td><strong>${fmtMoney(c.total)}</strong></td>
              <td></td>
            </tr>`).join("")}
          </tbody></table>
        </td></tr>` : "";
        return fila + detalle;
      }).join("") || `<tr><td colspan="4" class="empty">Sin cursos vendidos todavía.</td></tr>`}</tbody></table>
    </div>
  </div>
  `;
  })()}

  ${(()=>{
    const totalVendidosHist = DOCUMENTOS_POR_MES.reduce((s,m)=>s+m.vendidos,0);
    const totalGanadoHist = DOCUMENTOS_POR_MES.reduce((s,m)=>s+m.total,0);
    return `
  <div class="panel">
    <div class="panel-head"><h3>Documentos de cálculo vendidos por mes</h3><span class="count">${DOCUMENTOS_POR_MES.length} mes(es)</span></div>
    <div class="panel-body" style="padding:16px 20px 0;">
      <div class="notice" style="margin-bottom:16px;">Documento con membrete del despacho del cálculo de liquidación, \$49 MXN -- se ofrece solo después de dar el cálculo gratis en texto y de que la persona no tomó (o ignoró) la asesoría de pago.</div>
      <div class="stat-grid" style="grid-template-columns:repeat(2,1fr); margin-bottom:16px;">
        <div class="stat-card"><div class="bar"></div><div class="num">${totalVendidosHist}</div><div class="label">Documentos vendidos en total</div></div>
        <div class="stat-card ok"><div class="bar"></div><div class="num">${fmtMoney(totalGanadoHist)}</div><div class="label">Total ganado</div></div>
      </div>
    </div>
    <div class="panel-body" style="padding:0;">
      <table><thead><tr><th>Mes</th><th>Vendidos</th><th>Ganado</th></tr></thead>
      <tbody>${DOCUMENTOS_POR_MES.map(m=>{
        const [y,mm] = m.mes.split('-');
        const nombreMes = MESES_ES[parseInt(mm)-1];
        return `<tr>
          <td>${capitalize(nombreMes)} ${y}</td><td>${m.vendidos}</td><td><strong>${fmtMoney(m.total)}</strong></td>
        </tr>`;
      }).join("") || `<tr><td colspan="3" class="empty">Sin documentos vendidos todavía.</td></tr>`}</tbody></table>
    </div>
  </div>
  `;
  })()}

  ${isAdmin ? (()=>{
    const mp = MENSAJES_POR_DIA;
    const sobreUmbral = mp.mes_actual_total > mp.umbral_gratis;
    // La API manda los días más recientes primero (para la tabla); la
    // gráfica se lee de izquierda a derecha en orden cronológico, así que
    // aquí se invierte nada más para dibujarla.
    const diasAsc = [...(mp.dias||[])].reverse();
    const max = diasAsc.reduce((m,d)=>Math.max(m, d.enviados), 1);
    const hoy = new Date().toISOString().slice(0,10);
    const grafica = diasAsc.map(d=>{
      const fecha = new Date(d.dia + 'T00:00:00');
      const alto = Math.round((d.enviados / max) * 110) + (d.enviados>0 ? 4 : 0);
      const esHoy = d.dia === hoy;
      return `
        <div style="flex:1; display:flex; flex-direction:column; align-items:center; justify-content:flex-end; height:100%;" title="${d.enviados} mensaje(s) -- ${capitalize(diaSemanaCorto(d.dia))} ${d.dia}">
          <div style="font-size:10px; color:var(--ink); font-weight:700; margin-bottom:2px;">${d.enviados||''}</div>
          <div style="width:100%; max-width:20px; height:${alto}px; background:${esHoy?'var(--ink)':'#b9c3d6'}; border-radius:4px 4px 0 0;"></div>
          <div style="font-size:9px; color:var(--gray); margin-top:4px; text-align:center;">${DIAS_SEMANA_CORTO[fecha.getDay()]}<br>${fecha.getDate()}</div>
        </div>`;
    }).join("");
    return `
  <div class="panel">
    <div class="panel-head"><h3>Mensajes de WhatsApp enviados por día</h3><span class="count">últimos 30 días</span></div>
    <div class="panel-body" style="padding:16px 20px 0;">
      <div class="notice" style="margin-bottom:16px;">Cuenta TODO mensaje saliente (bot + recordatorios automáticos + mensajes manuales), un registro = un mensaje real cobrable por Meta. El umbral gratis de Meta es ${mp.umbral_gratis} mensajes de servicio al mes por número de negocio -- arriba de eso, cada uno se cobra.</div>
      <div class="stat-grid" style="grid-template-columns:repeat(1,1fr); margin-bottom:16px;">
        <div class="stat-card ${sobreUmbral ? '' : 'ok'}"><div class="bar"></div><div class="num">${mp.mes_actual_total}</div><div class="label">Enviados este mes ${sobreUmbral ? `(ya pasó el umbral gratis de ${mp.umbral_gratis})` : `(de ${mp.umbral_gratis} gratis)`}</div></div>
      </div>
      ${diasAsc.length ? `
      <div style="display:flex; align-items:flex-end; gap:4px; height:140px;">
        ${grafica}
      </div>
      <div style="font-size:10.5px; color:var(--gray); margin:6px 0 16px;">Pasa el cursor sobre una barra para ver la fecha y el total exacto.</div>
      ` : ''}
    </div>
    <div class="panel-body" style="padding:0;">
      <table><thead><tr><th>Fecha</th><th>Día</th><th>Mensajes enviados</th></tr></thead>
      <tbody>${(mp.dias||[]).map(d=>`<tr>
          <td>${d.dia}</td><td>${capitalize(diaSemanaCorto(d.dia))}</td><td>${d.enviados}</td>
        </tr>`).join("") || `<tr><td colspan="3" class="empty">Sin datos todavía.</td></tr>`}</tbody></table>
    </div>
  </div>
  `;
  })() : ''}
  ${isAdmin ? costosVsIngresosHTML() : ''}
  `;
}

function costosVsIngresosHTML(){
  const s = COSTOS_MENSUALES_STATE;
  const meses = s.meses || [];
  const mesActual = new Date().toISOString().slice(0,7);
  const iaAdminDisponible = meses.length && meses.some(m=>m.costo_ia_fuente==='api');
  return `
  <div class="panel">
    <div class="panel-head">
      <h3>Costos vs. Ingresos (¿vale la pena?)</h3>
      <button class="btn secondary" data-consultar-costos style="font-size:11px; padding:5px 10px;" ${s.cargando?'disabled':''}>${s.cargando?'Consultando...':(meses.length?'Actualizar':'Consultar')}</button>
    </div>
    <div class="panel-body" style="padding:16px 20px;">
      <div class="notice">Ingresos (asesorías + documentos + cursos), hosting, WhatsApp y comisión de Mercado Pago se calculan solos con datos reales. El costo de IA ${iaAdminDisponible ? 'también se trae solo de Anthropic' : 'todavía lo capturas tú una vez al mes (copiando el gasto real de Anthropic Console) porque la Admin API de Anthropic no acepta la llave de este plan'}. IVA e ISR se calculan con el régimen RESICO: los precios ya incluyen IVA (16%), y el ISR usa la tabla progresiva real de RESICO (1.00%-2.50% según el ingreso del mes, Art. 113-F LISR) — ajusta la tabla en costos_mensuales_resumen.php si cambia la reforma.</div>
      ${s.error ? `<div class="notice" style="color:var(--danger, #b3261e); margin-top:10px;">${escapeHTML(s.error)}</div>` : ''}
      ${!iaAdminDisponible ? `
      <div style="display:flex; gap:10px; align-items:end; flex-wrap:wrap; margin-top:14px;">
        <div class="field"><label>Mes</label><input type="month" id="costoMesInput" value="${mesActual}"></div>
        <div class="field"><label>Costo IA ($)</label><input type="number" id="costoIaInput" step="0.01" min="0" placeholder="0" style="width:110px;"></div>
        <button class="btn" id="guardarCostosBtn" ${s.guardando?'disabled':''}>${s.guardando?'Guardando...':'Guardar costo IA'}</button>
      </div>
      ` : ''}
    </div>
    ${meses.length ? `
    <div class="panel-body" style="padding:0;">
      <table><thead><tr>
        <th>Mes</th><th>Ingresos</th><th>Hosting</th><th>WhatsApp</th><th>Comisión MP</th><th>Costo IA</th><th>Margen</th><th>%</th><th>IVA</th><th>ISR</th><th>Margen neto</th><th>%</th><th></th>
      </tr></thead>
      <tbody>${meses.map(m=>{
        const [y,mm] = m.mes.split('-');
        const nombreMes = capitalize(MESES_ES[parseInt(mm)-1]) + ' ' + y;
        const margenColor = m.margen >= 0 ? 'var(--ok, #2e7d32)' : 'var(--danger, #b3261e)';
        const margenNetoColor = m.margen_neto >= 0 ? 'var(--ok, #2e7d32)' : 'var(--danger, #b3261e)';
        return `<tr>
          <td>${nombreMes}${!m.costos_completos ? ' <span style="color:var(--gray); font-size:11px;">(incompleto)</span>' : ''}</td>
          <td>${fmtMoney(m.ingresos_totales)} <span style="color:var(--gray); font-size:11px;">(${m.asesorias_vendidas} asesoría${m.asesorias_vendidas===1?'':'s'}, ${m.documentos_vendidos} doc., ${fmtMoney(m.ingreso_cursos)} cursos)</span></td>
          <td>${fmtMoney(m.costo_hosting)}</td>
          <td>${fmtMoney(m.costo_whatsapp)} <span style="color:var(--gray); font-size:11px;">(${m.whatsapp_enviados})</span></td>
          <td>${m.comision_mercadopago!=null ? fmtMoney(m.comision_mercadopago) : '—'}</td>
          <td>${m.costo_ia!=null ? fmtMoney(m.costo_ia) : '<span style="color:var(--gray);">sin captura</span>'}</td>
          <td style="color:${margenColor}; font-weight:700;">${fmtMoney(m.margen)}</td>
          <td style="color:${margenColor};">${m.margen_pct!=null ? m.margen_pct+'%' : '—'}</td>
          <td style="color:var(--gray);">${fmtMoney(m.iva_causado)}</td>
          <td style="color:var(--gray);">${fmtMoney(m.isr)} <span style="font-size:11px;">(${(m.isr_tasa*100).toFixed(2)}%)</span></td>
          <td style="color:${margenNetoColor}; font-weight:700;">${fmtMoney(m.margen_neto)}</td>
          <td style="color:${margenNetoColor};">${m.margen_neto_pct!=null ? m.margen_neto_pct+'%' : '—'}</td>
          <td>${!iaAdminDisponible ? `<button class="btn secondary" data-editar-costos-mes="${m.mes}" data-costo-ia="${m.costo_ia ?? ''}" style="font-size:11px; padding:4px 10px;">Editar IA</button>` : ''}</td>
        </tr>`;
      }).join("")}</tbody></table>
    </div>
    ` : (meses.length===0 && !s.cargando ? `<div class="panel-body" style="padding:0 20px 16px;"><div class="notice" style="margin:0;">Dale clic a "Consultar" para ver el historial.</div></div>` : '')}
  </div>
  `;
}

function cobrosHTML(){
  const conv = convenioSummary();
  const pendientes = conv.list.filter(k=>caseStage(k)!=='pagado');
  const pagados = conv.list.filter(k=>caseStage(k)==='pagado');
  return `
  <div class="stat-grid" style="grid-template-columns:repeat(4,1fr);">
    <div class="stat-card"><div class="bar"></div><div class="num">${fmtMoney(conv.total)}</div><div class="label">Total pactado en convenios (${conv.list.length})</div></div>
    <div class="stat-card ok"><div class="bar"></div><div class="num">${fmtMoney(conv.cobrado)}</div><div class="label">Cobrado / confirmado</div></div>
    <div class="stat-card warn"><div class="bar"></div><div class="num">${fmtMoney(conv.pendiente)}</div><div class="label">Pendiente de cobro</div></div>
    <div class="stat-card"><div class="bar" style="background:var(--brass);"></div><div class="num">${fmtMoney(conv.total*HONORARIO_PCT)}</div><div class="label">Honorarios (30% del total pactado)</div></div>
  </div>
  <div class="notice" style="margin-bottom:18px;">Los montos se toman de la cifra mencionada en la nota de cada asunto ("convenio por la cantidad de $X") y son un apoyo de seguimiento, no un estado de cuenta contable formal. El honorario se calcula como el 30% del monto de cada convenio — ajusta manualmente si algún caso tiene un porcentaje pactado distinto. Marca cada pago como cobrado desde la ficha del asunto (pestaña "Cobros") conforme se confirme.</div>
  <div class="panel">
    <div class="panel-head"><h3>Pendientes de cobro</h3><span class="count">${pendientes.length}</span></div>
    <div class="panel-body" style="padding:0;">
      <table><thead><tr><th>Actor</th><th>Demandado</th><th>Monto</th><th>Honorario (30%)</th><th>Fechas mencionadas</th><th>Socio</th></tr></thead>
      <tbody>${pendientes.map(k=>{ const m = montoConvenio(k); return `
        <tr data-id="${k.id}">
          <td>${escapeHTML(k.actor)}</td>
          <td>${escapeHTML(truncate(k.demandado,38))}</td>
          <td><strong>${fmtMoney(m)}</strong></td>
          <td style="color:var(--brass); font-weight:600;">${fmtMoney(m? m*HONORARIO_PCT : null)}</td>
          <td style="font-size:11.5px; color:var(--gray);">${extractFechasMencionadas(k.ultima_nota).map(fmtDate).join(', ') || '—'}</td>
          <td class="abogado-tag">${escapeHTML(assignedLawyer(k))}</td>
        </tr>`;}).join("") || `<tr><td colspan="6" class="empty">Sin convenios pendientes.</td></tr>`}</tbody></table>
    </div>
  </div>
  <div class="panel">
    <div class="panel-head"><h3>Convenios pagados</h3><span class="count">${pagados.length}</span></div>
    <div class="panel-body" style="padding:0;">
      <table><thead><tr><th>Actor</th><th>Demandado</th><th>Monto</th><th>Honorario (30%)</th><th>Socio</th></tr></thead>
      <tbody>${pagados.map(k=>{ const m = montoConvenio(k); return `
        <tr data-id="${k.id}">
          <td>${escapeHTML(k.actor)}</td>
          <td>${escapeHTML(truncate(k.demandado,38))}</td>
          <td><strong>${fmtMoney(m)}</strong></td>
          <td style="color:var(--brass); font-weight:600;">${fmtMoney(m? m*HONORARIO_PCT : null)}</td>
          <td class="abogado-tag">${escapeHTML(assignedLawyer(k))}</td>
        </tr>`;}).join("") || `<tr><td colspan="5" class="empty">Sin convenios pagados aún.</td></tr>`}</tbody></table>
    </div>
  </div>`;
}

function buildAgendaEntries(){
  const entries = [];
  // Un asunto concluido (marcado a mano o con status "pagado"/"ya no
  // quiso continuar") nunca debe seguir generando pendientes aquí -- antes
  // solo el bloque de "próxima acción IA" se cuidaba de esto
  // (!estaConcluido(k)), así que un caso concluido con un pago todavía sin
  // marcar "cobrado" (dato independiente del cierre manual del asunto)
  // se seguía mostrando como pendiente en Agenda y en "Qué hacer hoy".
  const cases = visibleCases().filter(k=>!estaConcluido(k));

  // Audiencias agendadas (preliminar / de juicio)
  cases.forEach(k=>{
    const aud = proximaAudiencia(k);
    if(aud) entries.push({tipo:'audiencia', fecha: aud.fecha, hora: aud.hora, k, label: aud.label, action:'pendiente_generico'});
  });

  // Pagos de convenio pendientes
  cases.filter(tieneConvenio).forEach(k=>{
    const meta = getMeta(k.id);
    let pagos = meta.pagos;
    if(!pagos || !pagos.length){
      const fechas = extractFechasMencionadas(k.ultima_nota);
      pagos = fechas.length ? fechas.map(f=>({fecha:f, monto:'', cobrado:false})) : [];
    }
    pagos.forEach((p,idx)=>{
      if(p.cobrado || !p.fecha) return;
      entries.push({
        tipo:'pago', fecha:p.fecha, hora: horaCorta(p.hora), k,
        label: `Pago programado — ${p.monto ? fmtMoney(parseFloat(p.monto)) : 'monto por confirmar (convenio total '+fmtMoney(montoConvenio(k))+')'}`,
        action:'pago', actionIdx: idx
      });
    });
  });

  // Vencimientos de prescripción (Título Décimo LFT, según tipo de asunto)
  cases.filter(isPrescripcionRelevant).forEach(k=>{
    const p = computePrescripcion(k);
    if(p) entries.push({tipo:'prescripcion', fecha: dateToISO(p.deadline), k, label:`Vence plazo de prescripción — ${p.plazo.articulo} (${p.daysLeft} día(s))`, action:'demanda'});
  });

  // Amparos
  cases.forEach(k=>{
    const meta = getMeta(k.id);
    if(meta.amparo_activo && meta.amparo_fecha_notif && !meta.amparo_presentado){
      const a = computeAmparoDeadline(meta);
      if(a) entries.push({tipo:'amparo', fecha: dateToISO(a.deadline), k, label:`Vence plazo para amparo directo — Art. 17 Ley de Amparo (${a.daysLeft} día(s) hábiles aprox.)`, action:'amparo'});
    }
    amparoInstanciasDeMeta(meta).forEach((ins, n)=>{
      const d = computeInstanciaDeadline(ins);
      if(d) entries.push({tipo:'amparo', fecha: dateToISO(d.deadline), k, label:`Vence plazo: ${AMPARO_INSTANCIA_TIPOS[ins.tipo][0].toLowerCase()}${ins.expediente?' '+ins.expediente:''} — ${d.fundamento} (${d.daysLeft} día(s) hábiles aprox.)`, action:'amparo_instancia', actionIdx:n});
    });
  });

  // Pendientes / términos personalizados
  cases.forEach(k=>{
    const meta = getMeta(k.id);
    (meta.pendientes||[]).forEach((it,idx)=>{
      if(it.cumplido || !it.fecha_inicio) return;
      let fecha;
      if(it.tipo === 'fecha_fija'){ fecha = it.fecha_inicio; }
      else {
        const dias = parseInt(it.dias);
        if(!dias) return;
        const start = addDaysDate(parseDate(it.fecha_inicio),1);
        const dl = it.tipo === 'habiles' ? addBusinessDays(start, dias) : addDaysDate(start, dias-1);
        fecha = dateToISO(dl);
      }
      entries.push({tipo:'pendiente', fecha, hora: horaCorta(it.hora), k, label: it.descripcion || 'Pendiente sin descripción', action:'pendiente', actionIdx: idx});
    });
  });

  // Asuntos estancados (sin la siguiente etapa dentro del plazo legal esperado)
  cases.forEach(k=>{
    const est = estancadoInfo(k);
    if(est) entries.push({tipo:'atraso', fecha: dateToISO(est.expected), k, label:`Se esperaba "${est.siguiente}" y no se ha registrado (${est.diasAtraso} día(s) de atraso)`, action:'abrir_etapas', actionIdx: est.siguienteKey});
  });

  // Citatorios/audiencias cuya fecha agendada ya pasó sin registrar
  // resultado -- ver citasAgendadasVencidasInfo(). Tipo separado de
  // 'atraso' (que es el plazo legal del SIGUIENTE trámite, un criterio
  // totalmente distinto e independiente -- varias de estas etapas ni
  // siquiera tienen plazoDias propio) para no pisar su clave en
  // agenda_avisos_cache.
  cases.forEach(k=>{
    citasAgendadasVencidasInfo(k).forEach(c=>{
      entries.push({tipo:'vencida', fecha: c.fechaProgramada, k, label:`"${c.label}" estaba agendada para el ${c.fechaProgramada} y no se ha registrado qué pasó (${c.diasAtraso} día(s))`, action:'abrir_etapas', actionIdx: c.etapaKey});
    });
  });

  // Próxima acción sugerida por el informe ejecutivo con IA (ver
  // ia_generar_resumen_expediente() en el servidor). La IA solo clasifica
  // la URGENCIA (alta/media/baja) -- nunca calcula una fecha, para no
  // repetir el mismo riesgo de "matemática legal inventada" que ya
  // evitamos en prescripción. La fecha de seguimiento la pone este código,
  // con días hábiles normales a partir de cuándo se generó el informe.
  cases.forEach(k=>{
    if(!k.urgencia_ia || !k.accion_sugerida_ia) return;
    // resumen_ejecutivo_generado_en viene con hora ("2026-08-26 12:27:00")
    // -- parseDate() espera solo la fecha, hay que recortarla primero o
    // devuelve null (Invalid Date) y este bloque se saltaba TODOS los casos.
    const generado = parseDate((k.resumen_ejecutivo_generado_en || '').slice(0, 10));
    if(!generado) return;
    const dias = DIAS_HABILES_POR_URGENCIA[k.urgencia_ia] || DIAS_HABILES_POR_URGENCIA.baja;
    const fecha = dateToISO(addBusinessDays(generado, dias));
    entries.push({tipo:'accion_ia', fecha, k, label: k.accion_sugerida_ia, action:'ver_informe'});
  });

  entries.sort((a,b)=> (a.fecha||'9999').localeCompare(b.fecha||'9999'));
  return entries;
}

// Manda al servidor los pendientes de los próximos 3 días (audiencia, pago,
// prescripción, amparo, pendiente, atraso) para que el cron diario
// (cron_recordatorio_abogado.php) le avise al abogado responsable por
// notificación push un día antes -- sin tener que reimplementar en PHP
// ninguno de los cálculos de plazo que ya hace buildAgendaEntries() (días
// hábiles/inhábiles, suspensión por conciliación, etc.). Se dispara solo,
// en silencio, cada vez que alguien abre el sistema -- si nadie lo abre en
// varios días el caché se queda desactualizado, pero es la misma
// limitación que ya tiene la sincronización con Google Calendar.
const AVISOS_ABOGADO_TIPOS = ['audiencia','pago','prescripcion','amparo','pendiente','atraso','vencida','accion_ia'];
// 'atraso', 'vencida' y 'accion_ia' son asuntos ESTANCADOS -- su fecha es
// cuándo debió pasar algo (o cuándo venció el seguimiento que propuso la
// IA), no una cita futura. Una vez que de verdad se atrasan, esa fecha se
// queda en el pasado para siempre -- a diferencia de los demás tipos (que
// solo tiene sentido avisar en una ventana de "próximos días"), estos se
// siguen mandando mientras sigan sin resolverse, sin importar cuántos
// días lleven atrás. Bug real confirmado (9 nov 2026): con el filtro
// viejo (fecha >= hoy) estos NUNCA volvían a entrar a la ventana una vez
// atrasados -- se calculaban bien y se veían en el Tablero, pero el push
// diario (cron_recordatorio_abogado.php) jamás los mandaba. 40 asuntos
// atorados que el sistema "sabía" pero nunca avisó a nadie. 'vencida'
// agregado el 15 nov 2026 (ver citasAgendadasVencidasInfo()) -- mismo
// comportamiento, una cita agendada vencida tampoco se "resuelve sola".
// 'prescripcion', 'amparo' y 'pago' agregados el mismo día (15 nov 2026,
// pedido explícito del usuario): mismo bug exacto que el de 9 nov, nunca
// corregido para estos 3 -- un plazo de prescripción/amparo que de verdad
// se venció (nadie presentó la demanda/amparo a tiempo) o un pago de
// convenio no cobrado dejaban de avisar por push al día siguiente de
// vencer (exigían `fecha >= hoy`), aunque siguieran viéndose como
// vencidos en la Agenda general en pantalla. Para prescripción/amparo
// esto es especialmente grave -- es justo el momento en que más urge que
// alguien lo note. 'pendiente' (to-dos manuales) se dejó fuera a
// propósito, sin pedirlo el usuario.
const AVISOS_ABOGADO_TIPOS_ABIERTOS = ['atraso', 'vencida', 'accion_ia', 'prescripcion', 'amparo', 'pago'];
async function syncAvisosAbogado(){
  if(!CURRENT_USER || CURRENT_USER.role === 'cliente') return;
  const hoy = new Date(); hoy.setHours(0,0,0,0);
  const hoyISO = dateToISO(hoy);
  const limiteISO = dateToISO(addDaysDate(hoy, 3));
  try{
    const entries = buildAgendaEntries()
      .filter(e => AVISOS_ABOGADO_TIPOS.includes(e.tipo)
        && e.fecha <= limiteISO
        && (AVISOS_ABOGADO_TIPOS_ABIERTOS.includes(e.tipo) || e.fecha >= hoyISO))
      .map(e => {
        const f = parseDate(e.fecha);
        const diasAtraso = (AVISOS_ABOGADO_TIPOS_ABIERTOS.includes(e.tipo) && f && f < hoy) ? daysBetween(f, hoy) : 0;
        return {
          expediente_id: e.k.id,
          clave: e.tipo + (e.actionIdx!=null ? ':'+e.actionIdx : ''),
          tipo: e.tipo,
          fecha: e.fecha,
          hora: e.hora || null,
          label: e.label,
          dias_atraso: diasAtraso,
        };
      });
    await api('POST', 'agenda_sync_avisos.php', {entries, todos: CURRENT_USER.role === 'Administrador'});
  }catch(err){}
}

const DIAS_HABILES_POR_URGENCIA = {alta:2, media:5, baja:10};

// ---------------------------------------------------------------
// Términos por desahogar (28 nov 2026, decisión del Lic.) -- la lista la
// calcula el servidor (api/terminos_helpers.php), la misma que usan los
// avisos al celular (cron_terminos_avisos.php). Aquí solo se pinta.
// Reemplaza al panel "Qué hacer hoy" del Tablero (nadie le hacía caso: era
// demasiado y se perdía). Lo demás sigue en Agenda general.
// ---------------------------------------------------------------
let TERMINOS = [];
async function loadTerminos(){
  if(!CURRENT_USER || CURRENT_USER.role === 'cliente'){ TERMINOS = []; return; }
  try{ const d = await api('GET', 'terminos_list.php'); TERMINOS = d.terminos || []; }
  catch(e){ TERMINOS = []; }
}
function terminosUrgentesCount(){ return TERMINOS.filter(t=> t.restantes <= 3).length; }
const TERMINO_COLOR = {
  rojo:{fg:'var(--red)', bg:'var(--red-bg)', txt:'Urgente'},
  naranja:{fg:'#c2561a', bg:'#fdeadc', txt:'2 a 3 días'},
  amarillo:{fg:'var(--amber)', bg:'var(--amber-bg)', txt:'Esta semana'},
  verde:{fg:'var(--green)', bg:'var(--green-bg)', txt:'Con tiempo'},
};
function terminoRestantesTxt(r){
  if(r < 0) return `Venció hace ${-r} día(s)`;
  if(r === 0) return 'Vence HOY';
  if(r === 1) return 'Vence mañana';
  return `Quedan ${r} días hábiles`;
}
function terminoFilaHTML(t){
  const c = TERMINO_COLOR[t.nivel] || TERMINO_COLOR.verde;
  const fecha = fmtDate(t.vence) + (t.hora ? ' ' + t.hora : '');
  const detalle = [t.fundamento, t.desde ? 'contado desde ' + fmtDate(t.desde) : '', t.origen==='audiencia' ? 'fecha de la audiencia' : ''].filter(Boolean).join(' · ');
  return `
  <div data-termino-abrir="${t.expediente_id}|${t.abrir}" style="display:flex; gap:12px; align-items:center; padding:10px 12px; margin-bottom:8px; border-left:5px solid ${c.fg}; background:${c.bg}; border-radius:6px; cursor:pointer;">
    <div style="min-width:118px; text-align:center;">
      <div style="font-weight:700; color:${c.fg}; font-size:13px;">${terminoRestantesTxt(t.restantes)}</div>
      <div style="font-size:11.5px; color:var(--gray);">${escapeHTML(fecha)}</div>
    </div>
    <div style="flex:1; min-width:0;">
      <div style="font-weight:700; font-size:14px;">${escapeHTML(t.que)}</div>
      <div style="font-size:12.5px;">Exp. ${escapeHTML(t.exp || String(t.expediente_id))} — ${escapeHTML(t.actor)}${t.demandado ? ' vs ' + escapeHTML(t.demandado) : ''}</div>
      <div style="font-size:11.5px; color:var(--gray);">${escapeHTML(detalle)}${t.abogado ? ' · ' + escapeHTML(t.abogado) : ''}</div>
    </div>
  </div>`;
}
function terminosHTML(){
  const grupos = [
    ['rojo', '🔴 Vencidos, hoy o mañana'],
    ['naranja', '🟠 2 a 3 días hábiles'],
    ['amarillo', '🟡 4 a 7 días hábiles'],
    ['verde', '🟢 Más de 7 días hábiles'],
  ];
  const cuerpo = grupos.map(([nivel, titulo])=>{
    const lista = TERMINOS.filter(t=>t.nivel===nivel);
    if(!lista.length) return '';
    return `<div class="panel"><div class="panel-head"><h3>${titulo}</h3><span class="count">${lista.length}</span></div>
      <div class="panel-body">${lista.map(terminoFilaHTML).join('')}</div></div>`;
  }).join('');
  return `
  ${cuerpo || '<div class="panel"><div class="panel-body"><div class="empty">Sin términos por desahogar.</div></div></div>'}
  <div class="notice" style="max-width:100%;">Clic en un término abre el expediente en la pestaña donde se marca como hecho (Etapas, Pendientes o Amparo).
  Los plazos se cuentan desde la fecha del acuerdo capturada, en días hábiles (sin sábados, domingos ni días inhábiles), para que sobren días.
  Réplica y objeciones (8 días, Art. 873-B LFT) si representamos a la actora; contestación (15 días, Art. 873-A) y contrarréplica (5 días, Art. 873-C) si representamos a la demandada.
  Los demás términos salen de la pestaña Pendientes y de Amparo. Aviso al celular cuando faltan 2 días hábiles (audiencias, 3).</div>`;
}
// ---------------------------------------------------------------
// Acuerdos del día (1 dic 2026, pedido del Lic.): acuerdos cuya fecha de publicación o de dictado es ese
// día (no la fecha en que el robot los bajó). La lista la arma el servidor (api/acuerdos_dia_helpers.php),
// la misma del aviso al celular de las 8:00 (cron_acuerdos_del_dia.php). Por omisión muestra AYER.
// ---------------------------------------------------------------
let ACUERDOS_DIA = {fecha:'', acuerdos:[], atrasados:[], cual:'ayer'};
function fechaISOLocal(d){ return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0'); }
async function loadAcuerdosDia(cual){
  if(!CURRENT_USER || CURRENT_USER.role === 'cliente'){ ACUERDOS_DIA = {fecha:'', acuerdos:[], atrasados:[], cual:'ayer'}; return; }
  cual = cual || ACUERDOS_DIA.cual || 'ayer';
  const d = new Date(); if(cual === 'ayer') d.setDate(d.getDate() - 1);
  const fecha = fechaISOLocal(d);
  try{ const r = await api('GET', 'acuerdos_dia_list.php?fecha=' + fecha); ACUERDOS_DIA = {fecha, acuerdos: r.acuerdos || [], atrasados: r.atrasados || [], cual}; }
  catch(e){ ACUERDOS_DIA = {fecha, acuerdos:[], atrasados:[], cual}; }
}
function acuerdosDiaPanelHTML(){
  const lista = ACUERDOS_DIA.acuerdos || [];
  const atr = ACUERDOS_DIA.atrasados || [];
  const atrHTML = atr.length ? `
    <div style="margin-bottom:10px; padding:8px 10px; border-radius:6px; background:var(--red-bg, #fdecea); border-left:5px solid var(--red, #b42318);">
      <div style="font-weight:700; font-size:13px; color:var(--red, #b42318); margin-bottom:6px;">⚠️ Llegaron tarde o sin fecha (${atr.length}) — revisar</div>
      ${atr.map(a=>`<div data-acuerdo-abrir="${a.expediente_id}" style="cursor:pointer; font-size:12.5px; margin-bottom:5px;">
        <b>Exp. ${escapeHTML(a.exp || String(a.expediente_id))}</b> ${escapeHTML(a.actor || '')} · ${escapeHTML(a.fuente)} ·
        ${a.motivo === 'sin_fecha' ? '<b>SIN FECHA</b>' : 'del ' + escapeHTML(fmtDate(a.fecha)) + ' (llegó tarde)'}<br>
        <span style="color:var(--gray);">${escapeHTML(String(a.resumen || '').slice(0, 300))}</span></div>`).join('')}
    </div>` : '';
  const btn = (c, txt)=> `<button class="btn ${ACUERDOS_DIA.cual===c?'':'secondary'}" data-acuerdos-dia="${c}" style="padding:4px 10px; font-size:12px;">${txt}</button>`;
  const filas = lista.map(a=>`
    <div data-acuerdo-abrir="${a.expediente_id}" style="display:flex; gap:12px; align-items:flex-start; padding:9px 12px; margin-bottom:8px; border-left:5px solid var(--navy, #1f2a44); background:var(--bg-soft, #f6f4ef); border-radius:6px; cursor:pointer;">
      <div style="min-width:120px;">
        <div style="font-weight:700; font-size:13px;">Exp. ${escapeHTML(a.exp || String(a.expediente_id))}</div>
        <div style="font-size:11.5px; color:var(--gray);">${escapeHTML(a.fuente)}${a.revisado ? ' · revisado' : ''}</div>
      </div>
      <div style="flex:1; min-width:0;">
        <div style="font-size:12.5px; font-weight:600;">${escapeHTML(a.actor || '')}${a.demandado ? ' vs ' + escapeHTML(a.demandado) : ''}</div>
        <div style="font-size:12.5px; white-space:pre-line;">${escapeHTML(String(a.resumen || '').slice(0, 600))}</div>
        ${a.abogado ? `<div style="font-size:11.5px; color:var(--gray);">${escapeHTML(a.abogado)}</div>` : ''}
      </div>
    </div>`).join('');
  return `
  <div class="panel" id="acuerdosDiaPanel">
    <div class="panel-head"><h3>📄 Acuerdos del ${ACUERDOS_DIA.fecha ? escapeHTML(fmtDate(ACUERDOS_DIA.fecha)) : 'día'}</h3>
      <span style="display:flex; gap:6px; align-items:center;">${btn('ayer','Ayer')}${btn('hoy','Hoy')}<span class="count">${lista.length}</span></span></div>
    <div class="panel-body">
      ${atrHTML}
      ${filas || '<div class="empty">No hubo acuerdos ese día.</div>'}
      <div style="font-size:11.5px; color:var(--gray); margin-top:6px;">Cuenta la fecha de publicación o de dictado del acuerdo (no cuando lo bajó el robot). Cada mañana a las 8:00 llega al celular el resumen del día anterior; arriba, en rojo, lo que entró al sistema con fecha anterior (llegó tarde) o sin fecha, para que nada se pase.</div>
    </div>
  </div>`;
}

function terminosPanelTableroHTML(){
  // 28-nov (pedido del Lic.): todos visibles en el Tablero, sin botón "Ver todos".
  const lista = TERMINOS;
  return `
  <div class="panel" id="terminosTableroPanel">
    <div class="panel-head"><h3>⏰ Términos por desahogar</h3><span class="count">${TERMINOS.length}</span></div>
    <div class="panel-body">
      ${lista.length ? lista.map(terminoFilaHTML).join('') : '<div class="empty">Sin términos por desahogar.</div>'}
    </div>
  </div>`;
}

// "Qué hacer hoy" (panel arriba del Tablero) -- reutiliza buildAgendaEntries()
// tal cual (mismos pendientes/vencimientos que ya se ven en la Agenda
// general y en las alertas de prescripción, con sus fechas y días ya
// calculados aquí en el frontend). Solo se manda a la IA lo vencido o
// próximo (5 días), ya resuelto en días -- la IA nunca calcula fechas, solo
// prioriza y redacta. Tope de 40 para no mandar un prompt gigante si hay
// muchísimos pendientes.
function entradasHoy(){
  const hoy = new Date(); hoy.setHours(0,0,0,0);
  return buildAgendaEntries()
    .map(e=>{
      const f = parseDate(e.fecha);
      return Object.assign({}, e, {dias: f ? daysBetween(hoy, f) : null});
    })
    .filter(e => e.dias === null || e.dias <= 5)
    .sort((a,b)=> (a.dias==null?9999:a.dias) - (b.dias==null?9999:b.dias))
    .slice(0, 40);
}

// Lista clicable y agrupada por urgencia -- ya no depende de la IA (el
// primer intento le pedía a la IA que redactara un párrafo, pero salía
// como texto plano no clicable y duplicaba la lista de abajo). Un clic en
// el nombre del caso abre el expediente (data-id, ver bindViewBody());
// el botón de la derecha resuelve la acción directo (.agenda-complete)
// sin salir del Tablero -- mismas filas que ya usa Agenda general.
function resumenHoyHTML(){
  const entradas = entradasHoy();
  if(!entradas.length){
    return `
    <div class="panel" id="resumenHoyPanel">
      <div class="panel-head"><h3>🎯 Qué hacer hoy</h3></div>
      <div class="panel-body"><div class="empty">Sin pendientes urgentes por ahora. Buen momento para revisar Alertas de prescripción con calma.</div></div>
    </div>`;
  }
  const urgentes = entradas.filter(e=> e.dias===null || e.dias<=1);
  const semana = entradas.filter(e=> e.dias!=null && e.dias>1);
  const bloqueHTML = (titulo, lista)=> lista.length ? `
    <div style="font-weight:700; font-size:11px; text-transform:uppercase; letter-spacing:.04em; color:var(--brass); margin:14px 0 4px;">${titulo}</div>
    ${lista.map(agendaRowHTML).join("")}
  ` : '';
  return `
  <div class="panel" id="resumenHoyPanel">
    <div class="panel-head"><h3>🎯 Qué hacer hoy</h3><span class="count">${entradas.length}</span></div>
    <div class="panel-body">
      ${bloqueHTML('Urgente / vencido', urgentes)}
      ${bloqueHTML('Esta semana', semana)}
    </div>
  </div>`;
}

// Resumen semanal del despacho -- solo para el Administrador: agrega,
// sobre los últimos 7 días, qué asuntos avanzaron de etapa, cuáles están
// en riesgo (prescripción crítica o estancados) y cuánto se cobró. Todo
// deterministico (mismas funciones que ya usan Tablero/Agenda) -- la IA
// solo redacta el texto a partir de estos datos, nunca calcula nada. Se
// genera a mano con un botón (no automático) porque es un reporte
// semanal, no algo que haga falta ver en cada visita al Tablero.
function metricsResumenSemanal(){
  const hoy = new Date(); hoy.setHours(0,0,0,0);
  const desde = addDaysDate(hoy, -7);
  // El historial trae hora real (no solo fecha) -- a diferencia de "hoy"
  // arriba (medianoche), aquí el límite superior tiene que ser mañana a
  // medianoche, si no cualquier cambio de HOY mismo (después de las
  // 00:00) quedaría fuera del rango.
  const hastaHistorial = addDaysDate(hoy, 1);
  const cases = visibleCases();

  // Avances = de verdad lo que el abogado HIZO en el sistema esta semana
  // (etapas guardadas, cobros marcados), tomado de expediente_historial
  // -- no la fecha del evento legal en sí (que puede ser de hace meses,
  // capturada apenas ahora). Cada entrada trae quién y a qué hora exacta.
  const avances = [];
  cases.forEach(k=>{
    const meta = getMeta(k.id);
    (meta.historial||[]).forEach(h=>{
      const esEtapa = /^etapa_/.test(h.campo);
      if(!esEtapa && h.campo !== 'cobros') return;
      if(!h.despues) return; // se dejó en blanco/se borró, no es un avance
      const f = new Date(h.ts);
      if(isNaN(f.getTime()) || f < desde || f >= hastaHistorial) return;
      const etiqueta = esEtapa
        ? ((ETAPAS_DEF.find(d => 'etapa_' + d.key === h.campo) || {}).label || h.campo)
        : 'Cobros actualizados';
      avances.push({k, etapa: etiqueta, usuario: h.usuario, ts: h.ts});
    });
  });

  const enRiesgo = [];
  cases.filter(isPrescripcionRelevant).forEach(k=>{
    const p = computePrescripcion(k);
    if(p && p.daysLeft <= 10) enRiesgo.push({k, motivo: `Prescripción vence en ${p.daysLeft} día(s)`});
  });
  cases.forEach(k=>{
    const est = estancadoInfo(k);
    if(est) enRiesgo.push({k, motivo: `Se esperaba "${est.siguiente}" y no se ha registrado (${est.diasAtraso} día(s) de atraso)`});
  });

  const cobros = [];
  let totalCobrado = 0;
  cases.forEach(k=>{
    const meta = getMeta(k.id);
    (meta.pagos||[]).forEach(p=>{
      if(!p.cobrado || !p.fecha_cobro) return;
      const f = parseDate(p.fecha_cobro);
      if(f && f >= desde && f <= hoy){
        const monto = parseFloat(p.monto) || 0;
        totalCobrado += monto;
        cobros.push({k, monto});
      }
    });
  });

  return {
    totalActivos: cases.filter(k=>!estaConcluido(k)).length,
    avances, enRiesgo, cobros, totalCobrado,
  };
}


async function cargarCostosMensuales(){
  if(COSTOS_MENSUALES_STATE.cargando) return;
  COSTOS_MENSUALES_STATE = {cargando:true, meses:COSTOS_MENSUALES_STATE.meses, error:null, guardando:false};
  renderViewBody();
  try{
    const r = await api('GET', 'costos_mensuales_resumen.php');
    COSTOS_MENSUALES_STATE = {cargando:false, meses:r.meses, error:null, guardando:false};
  }catch(err){
    COSTOS_MENSUALES_STATE = {cargando:false, meses:COSTOS_MENSUALES_STATE.meses, error:'No se pudo consultar: ' + err.message, guardando:false};
  }
  renderViewBody();
}

async function guardarCostosMensuales(datos){
  if(COSTOS_MENSUALES_STATE.guardando) return;
  COSTOS_MENSUALES_STATE = {...COSTOS_MENSUALES_STATE, guardando:true};
  renderViewBody();
  try{
    await api('POST', 'costos_mensuales_guardar.php', datos);
    await cargarCostosMensuales();
  }catch(err){
    COSTOS_MENSUALES_STATE = {...COSTOS_MENSUALES_STATE, guardando:false, error:'No se pudo guardar: ' + err.message};
    renderViewBody();
  }
}

async function cargarResumenSemanal(){
  if(RESUMEN_SEMANAL_STATE.cargando) return;
  RESUMEN_SEMANAL_STATE = {cargando:true, texto:null, error:null, generadoEn:null};
  renderViewBody();
  const m = metricsResumenSemanal();
  // Un mismo expediente puede tener varias etapas capturadas de un jalón
  // (ej. al dar de alta un caso que ya venía avanzado) -- todas quedan en
  // el historial con el mismo minuto. Sin agrupar, el resumen repetía el
  // nombre del caso una vez por etapa, lo cual se leía como info
  // duplicada aunque cada línea fuera un avance real distinto.
  const avancesPorCaso = new Map();
  [...m.avances].sort((a,b)=> new Date(a.ts) - new Date(b.ts)).forEach(x=>{
    let entry = avancesPorCaso.get(x.k.id);
    if(!entry){ entry = {k:x.k, etapas:[], usuario:x.usuario, ts:x.ts}; avancesPorCaso.set(x.k.id, entry); }
    entry.etapas.push(x.etapa);
    entry.usuario = x.usuario;
    entry.ts = x.ts;
  });
  const avancesAgrupados = Array.from(avancesPorCaso.values());
  const metricas = {
    totalActivos: m.totalActivos,
    avances: avancesAgrupados.map(e=> `${e.k.actor} vs ${e.k.demandado||'—'}: ${e.etapas.join(' → ')} -- registrado por ${e.usuario} el ${new Date(e.ts).toLocaleString('es-MX', {day:'2-digit', month:'short', year:'numeric', hour:'2-digit', minute:'2-digit'})}`),
    enRiesgo: m.enRiesgo.map(x=> `${x.k.actor} vs ${x.k.demandado||'—'}: ${x.motivo}`),
    cobros: m.cobros.map(x=> `${x.k.actor} vs ${x.k.demandado||'—'}: ${fmtMoney(x.monto)}`),
    totalCobrado: m.totalCobrado,
  };
  try{
    const r = await api('POST', 'resumen_semanal.php', {metricas});
    RESUMEN_SEMANAL_STATE = {cargando:false, texto:r.resumen, error:null, generadoEn:new Date().toISOString()};
  }catch(err){
    RESUMEN_SEMANAL_STATE = {cargando:false, texto:null, error:'No se pudo generar: ' + err.message, generadoEn:null};
  }
  renderViewBody();
}

// Convierte texto plano de la IA (líneas sueltas como encabezado de
// bloque, líneas que empiezan con "-" como viñetas) en HTML con
// jerarquía visual -- la IA solo redacta texto, el formato lo pone este
// código. Genérico: lo usa cualquier panel que le pida a la IA un reporte
// corto por bloques (hoy, el resumen semanal).
function formatearTextoBloques(texto){
  let html = '';
  let primerBloque = true;
  texto.split('\n').forEach(linea=>{
    const t = linea.trim();
    if(!t) return;
    if(t.startsWith('-')){
      html += `<div style="padding:3px 0 3px 16px; position:relative;"><span style="position:absolute; left:0; color:var(--brass);">•</span>${escapeHTML(t.replace(/^-\s*/, ''))}</div>`;
    } else {
      html += `<div style="font-weight:700; font-size:11px; text-transform:uppercase; letter-spacing:.04em; color:var(--brass); margin-top:${primerBloque?'0':'14px'}; margin-bottom:4px;">${escapeHTML(t)}</div>`;
      primerBloque = false;
    }
  });
  return html;
}

function resumenSemanalHTML(){
  const s = RESUMEN_SEMANAL_STATE;
  return `
  <div class="panel" id="resumenSemanalPanel">
    <div class="panel-head">
      <h3>📊 Resumen semanal del despacho</h3>
      <span class="count" style="display:flex; align-items:center; gap:8px;">
        ${s.generadoEn ? 'Generado ' + new Date(s.generadoEn).toLocaleString('es-MX', {day:'2-digit', month:'short', hour:'2-digit', minute:'2-digit'}) : ''}
        <button class="btn secondary" id="generarResumenSemanalBtn" style="padding:5px 12px; font-size:11.5px;" ${s.cargando?'disabled':''}>${s.cargando ? 'Generando <span class="loading-dots"><span></span><span></span><span></span></span>' : (s.texto ? '🔄 Regenerar' : '📊 Generar resumen semanal')}</button>
      </span>
    </div>
    ${s.texto || s.error || s.cargando ? `
    <div class="panel-body" style="padding:16px 20px;">
      ${s.cargando && !s.texto ? `<div class="empty">Analizando la última semana…</div>` : ''}
      ${s.texto ? `<div style="font-size:13.5px; line-height:1.6;">${formatearTextoBloques(s.texto)}</div>` : ''}
      ${s.error ? `<div class="notice" style="border-left:3px solid var(--red);">${escapeHTML(s.error)}</div>` : ''}
    </div>` : ''}
  </div>`;
}

function urgenciaBadgeHTML(urgencia){
  const info = {alta:{label:'Urgente', color:'var(--red)'}, media:{label:'Media', color:'var(--amber)'}, baja:{label:'Sin prisa', color:'var(--green)'}}[urgencia];
  if(!info) return '';
  return `<span style="flex-shrink:0; font-size:10.5px; font-weight:700; text-transform:uppercase; letter-spacing:.04em; color:${info.color}; border:1px solid ${info.color}; border-radius:99px; padding:2px 8px;">${info.label}</span>`;
}

const AGENDA_TIPO = {
  pago:{label:'Pago', color:'#a9814a'},
  prescripcion:{label:'Prescripción', color:'#a83a2f'},
  amparo:{label:'Amparo', color:'#3c5a86'},
  pendiente:{label:'Pendiente', color:'#3f6b4f'},
  atraso:{label:'Posible atraso', color:'#a83a2f'},
  vencida:{label:'Cita agendada vencida', color:'#a83a2f'},
  audiencia:{label:'Audiencia', color:'#3c5a86'},
  accion_ia:{label:'Sugerido por IA', color:'#8c6a2f'}
};

// Fila clicable de una entrada de buildAgendaEntries() -- compartida entre
// la Agenda general y el panel "Qué hacer hoy" del Tablero. El nombre/
// demandado (data-id) abre el expediente en el tab por default; el botón
// de la derecha resuelve la acción concreta (marcar cobrado, demanda
// presentada, etc.) sin salir de la lista -- ver el bloque ".agenda-complete"
// en bindViewBody().
const AGENDA_ACTION_LABEL = {pago:'Marcar cobrado', demanda:'Marcar demanda presentada', amparo:'Marcar amparo presentado', amparo_instancia:'Marcar presentado', pendiente:'Marcar cumplido', abrir_etapas:'Revisar etapas', pendiente_generico:'Revisar etapas', ver_informe:'Ver informe'};
function agendaRowHTML(e){
  const t = AGENDA_TIPO[e.tipo];
  return `<div class="alert-row" style="align-items:flex-start;">
    <div style="width:76px; flex-shrink:0; text-align:center; padding-top:2px;">
      <div style="font-size:11.5px; font-weight:700; color:${t.color};">${fmtDate(e.fecha)}</div>
      ${e.hora ? `<div style="font-size:10.5px; color:var(--gray);">${escapeHTML(e.hora)} hrs</div>` : ''}
    </div>
    <span class="badge" style="background:${t.color}1a; color:${t.color}; flex-shrink:0; margin-top:1px;">${t.label}</span>
    <div class="alert-info" data-id="${e.k.id}" style="cursor:pointer;">
      <div class="name">${escapeHTML(e.k.actor)} <span style="color:var(--gray); font-weight:400;">vs</span> ${escapeHTML(truncate(e.k.demandado,30))}</div>
      <div class="meta">${escapeHTML(e.label)} &middot; ${escapeHTML(assignedLawyer(e.k))}</div>
      ${e.chocaCon ? `<div style="font-size:11.5px; color:var(--red); font-weight:600; margin-top:2px;">&#9888; Mismo día y hora que la audiencia de ${escapeHTML(e.chocaCon)} en otro expediente</div>` : ''}
    </div>
    <button class="btn secondary agenda-complete" data-action="${e.action}" data-kid="${e.k.id}" data-idx="${e.actionIdx!=null?e.actionIdx:''}" style="flex-shrink:0; font-size:11px; padding:6px 10px;">${AGENDA_ACTION_LABEL[e.action]||'Marcar cumplido'}</button>
  </div>`;
}

// Marca las audiencias de socios distintos que caen el mismo día y hora,
// para que el choque de agenda salte a la vista en vez de descubrirse
// hasta que ya es tarde para reorganizarse.
function marcarChoquesDeAgenda(entries){
  const porFechaHora = {};
  entries.forEach(e=>{
    if(e.tipo!=='audiencia' || !e.hora) return;
    const clave = e.fecha+'|'+e.hora;
    (porFechaHora[clave] = porFechaHora[clave] || []).push(e);
  });
  Object.values(porFechaHora).forEach(grupo=>{
    if(grupo.length < 2) return;
    grupo.forEach(e=>{
      const otro = grupo.find(o=>o!==e && assignedLawyer(o.k)!==assignedLawyer(e.k));
      if(otro) e.chocaCon = assignedLawyer(otro.k);
    });
  });
  return entries;
}

let AGENDA_SOCIO = 'todos';
let AGENDA_TAB = 'general';
// Mes que se muestra en la pestaña "Calendario" de Agenda general (11 nov
// 2026, pedido explícito del usuario: ver la agenda en calendario visual,
// no solo como lista -- cada abogado ve la suya, el Administrador puede
// ver "Todos" o un socio en particular con el mismo selector AGENDA_SOCIO
// que ya usan las demás pestañas). null hasta el primer render, momento en
// que calendarioMesHTML() lo inicializa al mes actual.
let AGENDA_CAL_MES = null;
// Ancla (fecha ISO) para las vistas Semana/Día -- comparten una sola
// variable porque navegar en cualquiera de las 2 mueve la misma fecha de
// referencia; Mes sigue usando AGENDA_CAL_MES por separado (mes/año, no
// un día puntual). null hasta el primer render, se inicializa a hoy.
let AGENDA_CAL_DIA = null;
// Vista activa del calendario: 'mes' | 'semana' | 'dia' (11 nov 2026,
// pedido explícito del usuario: "que se pueda ver por semana y dia").
let AGENDA_CAL_VISTA = 'mes';
const AGENDA_CAL_DIAS = ['L','M','M','J','V','S','D']; // lunes-primero, solo para la cuadrícula del calendario
// Datos completos de cada chip del calendario visual (11 nov 2026, pedido
// explícito del usuario: "mismo efecto visual que Google Calendar" --
// tarjetas más pulidas + ver el detalle sin salir del calendario). Se
// llena en cada render de calendarioHTML(); el chip solo guarda su
// índice aquí (data-cal-idx) porque meter todo el detalle en atributos
// HTML sería más frágil (comillas, texto largo, etc.).
let CAL_POPOVER_ITEMS = [];

// El calendario muestra fechas puntuales del calendario del abogado --
// audiencias/citatorios agendados, pagos de convenio, vencimientos de
// plazo (prescripción/amparo), y pendientes manuales con fecha propia
// (ej. "Firma de demanda") -- pedido explícito del usuario (12 nov 2026,
// tras ver que un pendiente manual no aparecía ahí). "Posibles atrasos"/
// sugerencias de IA (tipo 'atraso'/'accion_ia') se quedan solo en la
// lista de "General" -- esos no tienen una fecha "agendada" propia (son
// una fecha límite calculada o una sugerencia de urgencia, no algo que
// el abogado programó), y su botón de acción sigue sin caber bien en una
// celda del calendario. Compartido entre las 3 vistas (mes/semana/día).
function calendarioItemsPorDia(all){
  const TIPOS_CALENDARIO_SIN_AUDIENCIA = ['pago', 'prescripcion', 'amparo', 'pendiente'];
  let itemsCalendario = all.filter(e => TIPOS_CALENDARIO_SIN_AUDIENCIA.includes(e.tipo));

  // Audiencias/citatorios: el calendario muestra TODAS las que tengan
  // fecha agendada, se hayan celebrado o no -- a propósito NO se sacan de
  // `all` (que solo trae, vía proximaAudiencia(), la "próxima pendiente"
  // de cada caso para la lista "General") sino de
  // audienciasParaCalendario(), que no excluye nada. Mismo filtro de
  // socio/concluidos que ya usa el resto de Agenda general.
  const isAdmin = CURRENT_USER.role === 'Administrador';
  let casesAudiencias = visibleCases().filter(k=>!estaConcluido(k));
  if(isAdmin && AGENDA_SOCIO !== 'todos'){
    casesAudiencias = casesAudiencias.filter(k => (assignedLawyers(k).length ? assignedLawyers(k) : ['Sin asignar']).includes(AGENDA_SOCIO));
  }
  casesAudiencias.forEach(k=>{
    audienciasParaCalendario(k).forEach(a=>{
      itemsCalendario.push({tipo:'audiencia', fecha:a.fecha, hora:a.hora, k, label:a.label});
    });
  });

  // Prescripción/amparo: además del día exacto del vencimiento, se duplica
  // un aviso "Vence mañana" un día antes -- mismo principio que ya usa el
  // push diario (cron_recordatorio_abogado.php avisa justo 1 día antes),
  // pedido explícito del usuario para que también se vea así en el
  // calendario visual, no solo el día del vencimiento.
  const avisosUnDiaAntes = itemsCalendario
    .filter(e => e.tipo === 'prescripcion' || e.tipo === 'amparo')
    .map(e => {
      const fechaAntes = parseDate(e.fecha);
      if(!fechaAntes) return null;
      return Object.assign({}, e, {
        fecha: dateToISO(addDaysDate(fechaAntes, -1)),
        label: '¡Vence mañana! ' + e.label,
        avisoAnticipado: true,
      });
    })
    .filter(Boolean);
  itemsCalendario = itemsCalendario.concat(avisosUnDiaAntes);

  const porDia = {};
  itemsCalendario.forEach(e=>{ (porDia[e.fecha] = porDia[e.fecha] || []).push(e); });
  // (3-dic-2026, pedido del Lic.) Primero lo de "todo el día" (sin hora), después lo que tiene hora, en orden.
  Object.values(porDia).forEach(list=>list.sort((a,b)=>(a.hora||'').localeCompare(b.hora||'')));
  return porDia;
}

// Punto de entrada del calendario -- pestañas Mes/Semana/Día + despacha a
// la vista activa. `all` ya viene filtrada (abogado solo ve lo suyo vía
// visibleCases(), y el Administrador ya aplicó el selector de socio).
function calendarioHTML(all){
  if(!AGENDA_CAL_MES){
    const hoy = new Date();
    AGENDA_CAL_MES = {y: hoy.getFullYear(), m: hoy.getMonth()};
  }
  if(!AGENDA_CAL_DIA) AGENDA_CAL_DIA = dateToISO(new Date());

  const porDia = calendarioItemsPorDia(all);
  CAL_POPOVER_ITEMS = [];

  const tabsHTML = `
  <div style="display:flex; gap:6px; margin-bottom:14px;">
    <button class="btn ${AGENDA_CAL_VISTA==='mes'?'':'secondary'}" data-cal-vista="mes" style="padding:5px 14px; font-size:12px;">Mes</button>
    <button class="btn ${AGENDA_CAL_VISTA==='semana'?'':'secondary'}" data-cal-vista="semana" style="padding:5px 14px; font-size:12px;">Semana</button>
    <button class="btn ${AGENDA_CAL_VISTA==='dia'?'':'secondary'}" data-cal-vista="dia" style="padding:5px 14px; font-size:12px;">Día</button>
  </div>`;

  if(AGENDA_CAL_VISTA === 'semana') return tabsHTML + calendarioSemanaHTML(porDia);
  if(AGENDA_CAL_VISTA === 'dia') return tabsHTML + calendarioDiaHTML(porDia);
  return tabsHTML + calendarioMesHTML(porDia);
}

// Reutilizada por las 3 vistas, para el mismo look de tarjeta pulida y el
// mismo popover de detalle al dar clic (ver abrirCalPopover()).
function calCeldaChip(e, grande){
  const t = AGENDA_TIPO[e.tipo];
  const idx = CAL_POPOVER_ITEMS.length;
  CAL_POPOVER_ITEMS.push(e);
  const tam = grande ? 'font-size:13px; padding:8px 10px;' : 'font-size:10.5px; padding:3px 6px;';
  // (3-dic-2026, pedido del Lic.) Con hora: barra de color a la izquierda y la hora en negritas.
  // Sin hora ("todo el día"): ficha con contorno, sin barra, para que se vea que es del día y no que falte la hora.
  const conHora = !!e.hora;
  const estilo = conHora
    ? `background:${t.color}26; border-left:3px solid ${t.color};`
    : `background:${t.color}10; border:1px solid ${t.color}66;`;
  const prefijo = conHora
    ? `<strong>${escapeHTML(e.hora.slice(0,5))}</strong> `
    : (grande ? `<span style="font-size:11px; color:var(--gray);">Todo el día &middot; </span>` : '');
  return `<div data-cal-idx="${idx}" title="${conHora ? '' : 'Todo el día (sin hora)'}" style="cursor:pointer; ${tam} ${estilo} color:var(--ink); border-radius:5px; margin-bottom:4px; white-space:${grande?'normal':'nowrap'}; overflow:hidden; text-overflow:ellipsis; box-shadow:0 1px 1px rgba(0,0,0,.06); ${e.avisoAnticipado?'border-style:dashed;':''}">${e.avisoAnticipado?'⏰ ':''}${prefijo}${escapeHTML(truncate(e.k.actor, grande?60:14))}${e.chocaCon?' &#9888;':''}</div>`;
}

// Reutiliza AGENDA_TIPO para los mismos colores por tipo que ya usa la
// vista de lista, y e.chocaCon (marcarChoquesDeAgenda()) para marcar el
// mismo choque de horario.
function calendarioMesHTML(porDia){
  const {y, m} = AGENDA_CAL_MES;
  const hoy = new Date(); hoy.setHours(0,0,0,0);
  const todayISO = dateToISO(hoy);
  const nombreMes = new Date(y, m, 1).toLocaleDateString('es-MX', {month:'long', year:'numeric'});

  const primerDiaSemana = (new Date(y, m, 1).getDay() + 6) % 7; // 0 = lunes
  const diasEnMes = new Date(y, m+1, 0).getDate();
  const celdas = [];
  for(let i=0;i<primerDiaSemana;i++) celdas.push(null);
  for(let d=1; d<=diasEnMes; d++) celdas.push(d);
  while(celdas.length % 7 !== 0) celdas.push(null);

  const MAX_VISIBLES = 3;
  const celdaHTML = (d)=>{
    if(d===null) return `<div style="min-height:92px; background:transparent;"></div>`;
    const fechaISO = `${y}-${String(m+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
    const items = porDia[fechaISO] || [];
    const esHoy = fechaISO === todayISO;
    const visibles = items.slice(0, MAX_VISIBLES);
    const resto = items.length - visibles.length;
    return `<div style="min-height:92px; border-radius:8px; border:1px solid var(--border); padding:6px; background:${esHoy?'#fdf3e0':'var(--paper)'};">
      <div style="font-size:11px; font-weight:${esHoy?'700':'400'}; color:${esHoy?'var(--brass)':'var(--gray)'}; margin-bottom:4px;">${d}${esHoy?' &middot; hoy':''}</div>
      ${visibles.map(e=>calCeldaChip(e,false)).join("")}
      ${resto>0 ? `<div style="font-size:10px; color:var(--gray); font-weight:600; padding-left:3px;">+${resto} más</div>` : ''}
    </div>`;
  };

  return `
  <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:12px; flex-wrap:wrap; gap:8px;">
    <div style="display:flex; gap:8px; align-items:center;">
      <button class="btn secondary" data-cal-nav="-1" style="padding:5px 10px;">&#8249;</button>
      <div style="font-family:var(--serif); font-size:16px; font-weight:700; text-transform:capitalize; min-width:170px; text-align:center;">${nombreMes}</div>
      <button class="btn secondary" data-cal-nav="1" style="padding:5px 10px;">&#8250;</button>
    </div>
    <button class="btn secondary" data-cal-nav="0" style="padding:5px 10px;">Hoy</button>
  </div>
  <div style="display:grid; grid-template-columns:repeat(7,1fr); gap:6px; margin-bottom:4px;">
    ${AGENDA_CAL_DIAS.map(d=>`<div style="text-align:center; font-size:11px; color:var(--gray); font-weight:700;">${d}</div>`).join("")}
  </div>
  <div style="display:grid; grid-template-columns:repeat(7,1fr); gap:6px;">
    ${celdas.map(celdaHTML).join("")}
  </div>`;
}

// Vista Semana (11 nov 2026, pedido explícito del usuario: "que se pueda
// ver por semana y dia") -- 7 columnas (lunes-primero) con los pendientes
// de cada día apilados por hora, sin intentar un grid de horas absoluto
// (con pocos pendientes por día, una lista simple se lee mejor y es más
// robusta que calcular posiciones por minuto).
function calendarioSemanaHTML(porDia){
  const ancla = parseDate(AGENDA_CAL_DIA) || new Date();
  const diaSemana = (ancla.getDay() + 6) % 7; // 0 = lunes
  const lunes = addDaysDate(ancla, -diaSemana);
  const hoy = new Date(); hoy.setHours(0,0,0,0);
  const todayISO = dateToISO(hoy);
  const dias = [];
  for(let i=0;i<7;i++) dias.push(addDaysDate(lunes, i));
  const rangoTexto = `${dias[0].toLocaleDateString('es-MX',{day:'numeric', month:'short'})} – ${dias[6].toLocaleDateString('es-MX',{day:'numeric', month:'short', year:'numeric'})}`;

  return `
  <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:12px; flex-wrap:wrap; gap:8px;">
    <div style="display:flex; gap:8px; align-items:center;">
      <button class="btn secondary" data-cal-nav="-1" style="padding:5px 10px;">&#8249;</button>
      <div style="font-family:var(--serif); font-size:15px; font-weight:700; min-width:200px; text-align:center;">${rangoTexto}</div>
      <button class="btn secondary" data-cal-nav="1" style="padding:5px 10px;">&#8250;</button>
    </div>
    <button class="btn secondary" data-cal-nav="0" style="padding:5px 10px;">Hoy</button>
  </div>
  <div style="display:grid; grid-template-columns:repeat(7,1fr); gap:8px;">
    ${dias.map(d=>{
      const fechaISO = dateToISO(d);
      const esHoy = fechaISO === todayISO;
      const items = porDia[fechaISO] || [];
      return `<div style="min-height:170px; border-radius:8px; border:1px solid var(--border); padding:8px; background:${esHoy?'#fdf3e0':'var(--paper)'};">
        <div style="font-size:11px; font-weight:700; color:${esHoy?'var(--brass)':'var(--ink)'}; margin-bottom:6px; text-align:center; text-transform:capitalize;">${d.toLocaleDateString('es-MX',{weekday:'short'})}<br><span style="font-size:16px;">${d.getDate()}</span></div>
        ${items.length ? items.map(e=>calCeldaChip(e,false)).join("") : `<div style="font-size:11px; color:var(--gray); text-align:center; padding-top:10px;">—</div>`}
      </div>`;
    }).join("")}
  </div>`;
}

// Vista Día -- misma fecha ancla que Semana, un solo día en grande con el
// detalle completo (sin truncar el nombre del actor).
function calendarioDiaHTML(porDia){
  const d = parseDate(AGENDA_CAL_DIA) || new Date();
  const fechaISO = dateToISO(d);
  const hoy = new Date(); hoy.setHours(0,0,0,0);
  const esHoy = fechaISO === dateToISO(hoy);
  const items = porDia[fechaISO] || [];
  const fechaLegible = d.toLocaleDateString('es-MX', {weekday:'long', day:'numeric', month:'long', year:'numeric'});

  return `
  <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:12px; flex-wrap:wrap; gap:8px;">
    <div style="display:flex; gap:8px; align-items:center;">
      <button class="btn secondary" data-cal-nav="-1" style="padding:5px 10px;">&#8249;</button>
      <div style="font-family:var(--serif); font-size:15px; font-weight:700; min-width:230px; text-align:center; text-transform:capitalize; color:${esHoy?'var(--brass)':'var(--ink)'};">${escapeHTML(fechaLegible)}${esHoy?' &middot; hoy':''}</div>
      <button class="btn secondary" data-cal-nav="1" style="padding:5px 10px;">&#8250;</button>
    </div>
    <button class="btn secondary" data-cal-nav="0" style="padding:5px 10px;">Hoy</button>
  </div>
  <div style="border-radius:8px; border:1px solid var(--border); padding:14px; background:${esHoy?'#fdf3e0':'var(--paper)'}; min-height:160px;">
    ${items.length ? items.map(e=>calCeldaChip(e,true)).join("") : `<div class="empty">Sin audiencias, pagos ni vencimientos este día.</div>`}
  </div>`;
}

// Ventana flotante con el detalle de un pendiente del calendario (11 nov
// 2026, pedido explícito del usuario: ver el detalle sin saltar directo
// al expediente, como hace Google Calendar). Se cierra sola al dar clic
// fuera, o al usar el botón "Abrir expediente".
function cerrarCalPopover(){
  const existente = document.getElementById('calPopover');
  if(existente) existente.remove();
  document.removeEventListener('click', calPopoverClickFuera, true);
}
function calPopoverClickFuera(ev){
  const pop = document.getElementById('calPopover');
  if(pop && !pop.contains(ev.target) && !ev.target.closest('[data-cal-idx]')) cerrarCalPopover();
}
function abrirCalPopover(idx, anchorEl){
  cerrarCalPopover();
  const e = CAL_POPOVER_ITEMS[idx];
  if(!e) return;
  const t = AGENDA_TIPO[e.tipo];
  const fechaLegible = (()=>{
    const d = parseDate(e.fecha);
    return d ? d.toLocaleDateString('es-MX', {weekday:'long', day:'numeric', month:'long'}) : e.fecha;
  })();
  const pop = document.createElement('div');
  pop.id = 'calPopover';
  pop.style.cssText = `position:fixed; z-index:300; background:var(--paper); border:1px solid var(--border); border-radius:10px; box-shadow:0 10px 30px rgba(0,0,0,.25); width:270px; font-size:13px; overflow:hidden;`;
  pop.innerHTML = `
    <div style="background:${t.color}; color:#fff; padding:10px 14px; font-size:11px; font-weight:700; text-transform:uppercase; letter-spacing:.04em;">${escapeHTML(t.label||e.tipo)}</div>
    <div style="padding:14px;">
      <div style="font-weight:700; margin-bottom:3px; line-height:1.3; color:var(--ink);">${escapeHTML(e.label)}</div>
      <div style="color:var(--gray); margin-bottom:8px; text-transform:capitalize;">${escapeHTML(fechaLegible)}${e.hora?' &middot; '+escapeHTML(e.hora.slice(0,5))+' hrs':' &middot; todo el día'}</div>
      <div style="margin-bottom:12px; padding-top:8px; border-top:1px solid var(--border); color:var(--ink);">${escapeHTML(e.k.actor)} <span style="color:var(--gray);">vs</span> ${escapeHTML(truncate(e.k.demandado||'—',40))}${e.k.exp?`<br><span style="color:var(--gray); font-size:12px;">Exp. ${escapeHTML(e.k.exp)}</span>`:''}</div>
      <button class="btn" id="calPopoverAbrir" style="width:100%; padding:7px;">Abrir expediente</button>
    </div>
  `;
  document.body.appendChild(pop);

  const r = anchorEl.getBoundingClientRect();
  const popRect = pop.getBoundingClientRect();
  let left = Math.min(r.left, window.innerWidth - popRect.width - 10);
  left = Math.max(10, left);
  let top = r.bottom + 6;
  if(top + popRect.height > window.innerHeight - 10) top = Math.max(10, r.top - popRect.height - 6);
  pop.style.left = left + 'px';
  pop.style.top = top + 'px';

  document.getElementById('calPopoverAbrir').addEventListener('click', ()=>{
    cerrarCalPopover();
    const k = findCase(e.k.id);
    if(k) openModal(k);
  });
  setTimeout(()=>document.addEventListener('click', calPopoverClickFuera, true), 0);
}

const PROSPECTO_ESTATUS_LABEL = {nuevo:'Nuevo', contactado:'Contactado', descartado:'Descartado', convertido:'Convertido'};
const PROSPECTO_ESTATUS_BADGE = {nuevo:'crit', contactado:'warn', descartado:'closed', convertido:'ok'};
const PROSPECTO_TIPO_LABEL = {despido:'Despido (litigio)', asesoria_paga:'Asesoría', control_expedientes:'Control de Expedientes', reclamo:'Reclamo', atencion_directa:'Quiere hablar con alguien', interes_curso:'Interés en curso'};
const PROSPECTO_TIPO_BADGE = {despido:'convenio', asesoria_paga:'interrumpida', control_expedientes:'ok', reclamo:'crit', atencion_directa:'warn', interes_curso:'interrumpida'};
// (14-dic-2026, decisión del Lic.) "Asesoría" solo se muestra si PAGÓ ("✅ Asesoría pagada").
// Quien solo mostró interés no lleva etiqueta (en la base sigue con tipo asesoria_paga
// para los seguimientos). $pagada = tiene_asesoria_confirmada.
function prospectoTipoBadge(tipo, pagada, style){
  const st = style ? ` style="${style}"` : '';
  if(tipo === 'asesoria_paga') return pagada ? `<span class="badge ok"${st}>✅ Asesoría pagada</span>` : '';
  return `<span class="badge ${PROSPECTO_TIPO_BADGE[tipo]||'closed'}"${st}>${PROSPECTO_TIPO_LABEL[tipo]||tipo}</span>`;
}

function prospectosHTML(){
  if(!PROSPECTOS.length){
    return `<div class="panel"><div class="panel-body" style="padding:24px;">
      <div class="notice">Todavía no hay prospectos. En cuanto el asistente de WhatsApp detecte a alguien interesado en la asesoría de pago, en un curso, o en Control de Expedientes, aparecerá aquí.</div>
    </div></div>`;
  }
  // Por default la lista solo muestra lo pendiente por atender: los
  // "nuevo" y cualquiera con un mensaje sin leer (aunque ya esté
  // contactado o convertido, si escribió algo nuevo sigue necesitando que
  // alguien lo revise). En cuanto lo contactas, lo conviertes o lo
  // descartas (y no tiene nada sin leer) se quita solo de la lista, para
  // que no se acumulen los que ya se están atendiendo o ya se cerraron.
  // "descartado" es que el despacho no toma el litigio, no que se deje de
  // contestarle a la persona — el bot le sigue contestando solo (ver
  // prospectos_update.php), por eso también puede reaparecer si escribe.
  // Un prospecto de asesoría de pago que YA tiene una cita confirmada
  // (pagó y quedó agendado solo, sin intervención humana) no cuenta como
  // "pendiente" solo por seguir con estatus='nuevo' -- nada quedó
  // marcado como convertido automáticamente al pagar, así que sin este
  // filtro se acumulaban para siempre inflando el conteo de la pestaña
  // "Asesorías $399" con casos ya resueltos. Un mensaje nuevo de esa
  // misma persona (ej. una duda antes de su cita) sigue contando como
  // pendiente igual que siempre.
  const esPendiente = p => (p.estatus === 'nuevo' && !p.tiene_asesoria_confirmada) || (p.mensaje_nuevo && p.estatus !== 'descartado');
  // Red de seguridad aparte del badge de "mensaje nuevo": ese badge se
  // apaga en cuanto se abre el chat (marcar_visto), aunque nadie le haya
  // contestado de verdad -- si el bot está pausado (un humano lleva el
  // caso) y el ÚLTIMO mensaje sigue siendo del cliente, es algo real sin
  // responder sin importar si ya se vio o no. Caso real detectado: un
  // cliente con asesoría pagada preguntó si podía cambiar su cita y se
  // quedó sin respuesta varios días porque el bot estaba pausado (correcto,
  // un humano lleva ese caso) pero nadie se dio cuenta.
  // Se excluyen los cierres simples ("Gracias", "Listo", "Sale. Gracias")
  // -- hallazgo real: el panel se llenaba de casos así, que no necesitan
  // ninguna respuesta real, tapando los que sí importan.
  const pausadosSinContestar = PROSPECTOS.filter(p => p.pausado_bot && p.estatus !== 'descartado' && p.ultimo_mensaje_direccion === 'entrante' && !esCierreSimple(p.ultimo_mensaje_texto));
  // La casilla de búsqueda del topbar (nombre o teléfono) también aplica
  // aquí — antes solo filtraba Expedientes (ver visibleCases()). Mientras
  // se busca, se ignora el filtro de "solo pendientes": alguien que busca
  // a una persona por nombre/teléfono la quiere encontrar sin importar su
  // estatus.
  const buscando = SEARCH_TERM.trim() !== '';
  // Pestaña Asesorías = solo las PAGADAS (14-dic, decisión del Lic.); al buscar salen todas.
  let base = PROSPECTOS.filter(p => p.tipo === PROSPECTOS_TAB && (buscando || PROSPECTOS_TAB !== 'asesoria_paga' || p.tiene_asesoria_confirmada));
  if(buscando){
    const q = SEARCH_TERM.trim().toLowerCase();
    base = base.filter(p => (p.nombre||'').toLowerCase().includes(q) || (p.telefono||'').toLowerCase().includes(q));
  }
  const visibles = buscando ? base : base.filter(p => PROSPECTOS_MOSTRAR_ATENDIDOS || esPendiente(p));
  const atendidosOcultos = buscando ? [] : base.filter(p => !esPendiente(p));

  const pendientesAsesoria = PROSPECTOS.filter(p=>p.tipo==='asesoria_paga' && p.tiene_asesoria_confirmada && esPendiente(p)).length;
  const pendientesControlExp = PROSPECTOS.filter(p=>p.tipo==='control_expedientes' && esPendiente(p)).length;
  const pendientesReclamos = PROSPECTOS.filter(p=>p.tipo==='reclamo' && esPendiente(p)).length;
  const pendientesAtencionDirecta = PROSPECTOS.filter(p=>p.tipo==='atencion_directa' && esPendiente(p)).length;
  const pendientesCursos = PROSPECTOS.filter(p=>p.tipo==='interes_curso' && esPendiente(p)).length;
  const tabsHTML = `
  <div style="display:flex; gap:8px; margin-bottom:16px; flex-wrap:wrap;">
    <button class="btn ${PROSPECTOS_TAB==='asesoria_paga'?'':'secondary'}" data-prospectos-tab="asesoria_paga" style="padding:8px 16px;">Asesorías pagadas ${pendientesAsesoria>0?`<span class="nav-badge">${pendientesAsesoria}</span>`:""}</button>
    <button class="btn ${PROSPECTOS_TAB==='interes_curso'?'':'secondary'}" data-prospectos-tab="interes_curso" style="padding:8px 16px;">Interés en cursos ${pendientesCursos>0?`<span class="nav-badge">${pendientesCursos}</span>`:""}</button>
    <button class="btn ${PROSPECTOS_TAB==='control_expedientes'?'':'secondary'}" data-prospectos-tab="control_expedientes" style="padding:8px 16px;">Control de Expedientes ${pendientesControlExp>0?`<span class="nav-badge">${pendientesControlExp}</span>`:""}</button>
    <button class="btn ${PROSPECTOS_TAB==='reclamo'?'':'secondary'}" data-prospectos-tab="reclamo" style="padding:8px 16px;">Reclamos ${pendientesReclamos>0?`<span class="nav-badge">${pendientesReclamos}</span>`:""}</button>
    <button class="btn ${PROSPECTOS_TAB==='atencion_directa'?'':'secondary'}" data-prospectos-tab="atencion_directa" style="padding:8px 16px;">Quiere hablar con alguien ${pendientesAtencionDirecta>0?`<span class="nav-badge">${pendientesAtencionDirecta}</span>`:""}</button>
  </div>`;

  const TITULOS_TAB = {despido:'Prospectos de despido', asesoria_paga:'Asesorías pagadas', control_expedientes:'Despachos interesados en Control de Expedientes', reclamo:'Reclamos y conversaciones urgentes', atencion_directa:'Piden que les llamen (sin queja de por medio)', interes_curso:'Interés en cursos en línea'};
  const pausadosSinContestarHTML = pausadosSinContestar.length ? `
  <div class="panel" style="margin-bottom:16px; border-left:3px solid var(--red);">
    <div class="panel-head"><h3>⚠️ Pausados con algo sin contestar</h3><span class="count">${pausadosSinContestar.length}</span></div>
    <div class="panel-body" style="padding:0;">
      ${pausadosSinContestar.map(p=>`
      <div class="alert-row" style="align-items:flex-start; cursor:pointer;" data-prospecto-abrir="${p.id}">
        ${prospectoTipoBadge(p.tipo, p.tiene_asesoria_confirmada, 'flex-shrink:0; margin-top:1px;')}
        <div class="alert-info">
          <div class="name">${escapeHTML(p.nombre || p.telefono)}</div>
          <div class="detail" style="color:var(--gray);">${escapeHTML(truncate(p.ultimo_mensaje_texto||'', 100))}</div>
        </div>
        <div style="flex-shrink:0; font-size:11px; color:var(--gray); white-space:nowrap;">${fmtDate(p.ultima_actividad)}</div>
      </div>`).join("")}
    </div>
  </div>
  ` : '';
  return pausadosSinContestarHTML + tabsHTML + `
  <div class="panel">
    <div class="panel-head"><h3>${TITULOS_TAB[PROSPECTOS_TAB]}</h3><span class="count">${visibles.length}</span></div>
    <div class="panel-body" style="padding:0;">
      ${!visibles.length ? `<div class="notice" style="margin:16px;">${buscando ? `Ningún prospecto coincide con "${escapeHTML(SEARCH_TERM.trim())}".` : 'No hay nada pendiente por atender ahora mismo.'}</div>` : visibles.map(p=>`
      <div class="alert-row" style="align-items:flex-start; cursor:pointer; ${PROSPECTO_ABIERTO===p.id?'background:var(--parchment);':(p.mensaje_nuevo?'background:#fdf3e7;':'')}" data-prospecto-abrir="${p.id}">
        <span class="badge ${PROSPECTO_ESTATUS_BADGE[p.estatus]||'warn'}" style="flex-shrink:0; margin-top:1px;">${PROSPECTO_ESTATUS_LABEL[p.estatus]||p.estatus}</span>
        <div class="alert-info">
          <div class="name" style="${p.mensaje_nuevo?'font-weight:700;':''}">${escapeHTML(p.nombre || 'Sin nombre')} <span style="color:var(--gray); font-weight:400;">&middot; ${escapeHTML(p.estado_ubicacion||'sin estado')}</span></div>
          <div class="meta" style="${p.mensaje_nuevo?'color:var(--ink); font-weight:600;':''}">${escapeHTML(p.telefono)}</div>
          ${p.curso_interes ? `<div style="font-size:12px; color:var(--brass); font-weight:700; margin-top:4px;">Curso: ${escapeHTML(p.curso_interes)}</div>` : ''}
          ${p.resumen_caso ? `<div style="font-size:12px; color:var(--ink); margin-top:4px; white-space:normal; overflow-wrap:break-word;">${escapeHTML(p.resumen_caso)}</div>` : ''}
          ${p.ultimo_mensaje_texto ? `<div style="font-size:11.5px; color:var(--gray); margin-top:4px; white-space:normal; overflow-wrap:break-word; font-style:italic;">${p.ultimo_mensaje_direccion==='entrante'?'Cliente':'Bot/Tú'}: "${escapeHTML(truncate(p.ultimo_mensaje_texto,220))}" &middot; ${fmtFechaHora(p.ultima_actividad)}</div>` : ''}
        </div>
        ${prospectoTipoBadge(p.tipo, p.tiene_asesoria_confirmada, 'flex-shrink:0; margin-top:1px;')}
        <span class="badge ${p.asignado_nombre?'ok':'warn'}" style="flex-shrink:0; margin-top:1px;">${p.asignado_nombre ? escapeHTML(p.asignado_nombre) : 'Sin turnar'}</span>
        <div style="flex-shrink:0; display:flex; flex-direction:column; align-items:flex-end; gap:5px; min-width:34px;">
          <div style="font-size:11px; color:var(--gray);">${fmtFechaHora(p.ultima_actividad || p.actualizado_en)}</div>
          ${p.mensajes_sin_leer > 0 ? `<span style="background:#25D366; color:#fff; border-radius:999px; min-width:20px; height:20px; padding:0 6px; display:inline-flex; align-items:center; justify-content:center; font-size:11px; font-weight:700; line-height:1;">${p.mensajes_sin_leer > 99 ? '99+' : p.mensajes_sin_leer}</span>` : ''}
          ${p.estatus !== 'descartado' ? `<button class="btn secondary" data-prospecto-descartar-rapido="${p.id}" style="padding:3px 8px; font-size:10.5px; white-space:nowrap;">Descartar</button>` : ''}
        </div>
      </div>`).join("")}
    </div>
  </div>
  ${atendidosOcultos.length ? `<div class="notice" style="max-width:100%;">${PROSPECTOS_MOSTRAR_ATENDIDOS
    ? `Mostrando también los ya atendidos, convertidos y descartados. <button class="btn secondary" data-prospectos-toggle-atendidos style="padding:4px 10px; font-size:11px; margin-left:6px;">Ocultarlos de nuevo</button>`
    : `Hay ${atendidosOcultos.length} prospecto${atendidosOcultos.length===1?'':'s'} ya contactado${atendidosOcultos.length===1?'':'s'}, convertido${atendidosOcultos.length===1?'':'s'} o descartado${atendidosOcultos.length===1?'':'s'} oculto${atendidosOcultos.length===1?'':'s'}. <button class="btn secondary" data-prospectos-toggle-atendidos style="padding:4px 10px; font-size:11px; margin-left:6px;">Mostrarlos</button>`}</div>` : ""}
  `;
}

function prospectoDetalleHTML(p){
  const isAdmin = CURRENT_USER.role === 'Administrador';
  return `
      <div style="display:flex; gap:10px; flex-wrap:wrap; align-items:center; margin-bottom:14px;">
        ${prospectoTipoBadge(p.tipo, p.tiene_asesoria_confirmada)}
        <select data-prospecto-estatus="${p.id}" style="padding:7px 10px; border:1px solid var(--border); border-radius:8px; font-size:12px;">
          ${Object.keys(PROSPECTO_ESTATUS_LABEL).map(k=>`<option value="${k}" ${p.estatus===k?'selected':''}>${PROSPECTO_ESTATUS_LABEL[k]}</option>`).join("")}
        </select>
        <label style="display:flex; align-items:center; gap:6px; font-size:12px; color:var(--gray);">
          <input type="checkbox" data-prospecto-pausado="${p.id}" ${p.pausado_bot?'checked':''}> Bot pausado (seguimiento humano)
        </label>
        ${isAdmin ? (p.bloqueado
          ? `<button class="btn secondary" data-desbloquear-numero="${escapeHTML(p.telefono)}" style="font-size:11px; padding:6px 10px; color:var(--danger, #b3261e);">🚫 Bloqueado — quitar bloqueo</button>`
          : `<button class="btn secondary" data-bloquear-numero="${escapeHTML(p.telefono)}" style="font-size:11px; padding:6px 10px;">Bloquear número</button>`
        ) : (p.bloqueado ? `<span class="badge crit">🚫 Número bloqueado</span>` : '')}
        ${isAdmin ? `<label style="display:flex; align-items:center; gap:6px; font-size:12px; color:var(--gray);">
          Turnar a
          <select data-prospecto-asignado="${p.id}" style="padding:7px 10px; border:1px solid var(--border); border-radius:8px; font-size:12px;">
            <option value="">Sin asignar (yo lo atiendo)</option>
            ${EQUIPO.map(u=>`<option value="${u.id}" ${p.asignado_a===u.id?'selected':''}>${escapeHTML(u.name)}</option>`).join("")}
          </select>
        </label>` : `<span class="badge ok">Turnado a ti</span>`}
        ${p.expediente_id ? `<span class="badge ok">Convertido en expediente ${escapeHTML(p.expediente_exp||'')}</span>` : `<button class="btn secondary" data-prospecto-convertir="${p.id}" style="font-size:11px; padding:6px 10px;">Convertir en expediente</button>`}
      </div>
      <div class="notice" style="margin-bottom:14px;">
        ${p.curso_interes ? `<strong>Curso de interés:</strong> ${escapeHTML(p.curso_interes)}<br>` : ""}
        ${p.resumen_caso ? `<strong>Resumen del caso (según el bot):</strong> ${escapeHTML(p.resumen_caso)}<br>` : ""}
        <button class="btn secondary" data-prospecto-generar-resumen="${p.id}" style="font-size:11px; padding:5px 10px; margin-top:${p.resumen_caso?'8px':'0'};">${p.resumen_caso ? 'Regenerar resumen' : 'Generar resumen'}</button>
      </div>
      <div class="chat-scroll" style="border:1px solid var(--border); border-radius:8px; padding:12px; margin-bottom:12px; background:var(--parchment);">
        ${PROSPECTO_MENSAJES.length ? PROSPECTO_MENSAJES.map(m=>`
          <div style="margin-bottom:10px; text-align:${m.direccion==='entrante'?'left':'right'};">
            <div style="display:inline-block; max-width:80%; padding:8px 12px; border-radius:10px; font-size:13px; background:${m.direccion==='entrante'?'#fff':'var(--ink)'}; color:${m.direccion==='entrante'?'var(--ink)':'#fff'}; text-align:left;">
              ${mensajeContenidoHTML(m)}
              <div style="font-size:10px; opacity:.6; margin-top:3px;">${mensajeMetaHTML(m, 'Tú')}</div>
            </div>
          </div>`).join("") : `<div class="notice">Sin mensajes todavía.</div>`}
      </div>
      <div style="display:flex; gap:8px;">
        <input type="text" id="prospectoRespuestaInput" placeholder="Escribe una respuesta por WhatsApp..." style="flex:1; padding:9px 11px; border:1px solid var(--border); border-radius:8px; font-size:16px;">
        <button class="btn" id="prospectoEnviarBtn" data-telefono="${escapeHTML(p.telefono)}">Enviar</button>
        <label class="btn secondary" style="padding:9px 12px; cursor:pointer;" title="Mandar una imagen o PDF (ej. comprobante de devolución, cálculo)">
          📎<input type="file" accept="image/jpeg,image/png,image/webp,application/pdf" id="prospectoImagenInput" data-telefono="${escapeHTML(p.telefono)}" style="display:none;">
        </label>
      </div>
  `;
}

// Abre el detalle de un prospecto en un modal (igual que en Conversaciones)
// para poder revisarlo de un vistazo sin perder el lugar en la lista.
function abrirProspectoModal(id){
  PROSPECTO_ABIERTO = id;
  renderProspectoModal();
  document.getElementById('modalOverlay').classList.add('show');
}

function cerrarProspectoModal(){
  closeModal();
  PROSPECTO_ABIERTO = null;
}

function renderProspectoModal(){
  const p = PROSPECTOS.find(x=>x.id===PROSPECTO_ABIERTO);
  if(!p) return;
  const overlay = document.getElementById('modalOverlay');
  overlay.innerHTML = `<div class="modal" style="max-width:1040px;">
    <div class="modal-head">
      <button class="close" id="modalClose">&times;</button>
      <h2>${escapeHTML(p.nombre || 'Sin nombre')}</h2>
      <div class="sub">${escapeHTML(p.telefono)} · <a href="api/cita_evidencia.php?telefono=${encodeURIComponent(p.telefono||'')}" target="_blank" rel="noopener" title="PDF con el pago, el servicio y la plática completa, para una reclamación de Mercado Pago">📄 Evidencia de su asesoría pagada</a></div>
    </div>
    <div class="modal-body">${prospectoDetalleHTML(p)}</div>
  </div>`;
  document.getElementById('modalClose').addEventListener('click', cerrarProspectoModal);
  overlay.addEventListener('click', (e)=>{ if(e.target===overlay) cerrarProspectoModal(); });
  bindProspectoModalEvents();
  const scroll = overlay.querySelector('.chat-scroll');
  if(scroll) scroll.scrollTop = scroll.scrollHeight;
}

function bindProspectoModalEvents(){
  document.querySelectorAll('[data-borrar-mensaje]').forEach(a=>{
    a.addEventListener('click', async (e)=>{
      e.preventDefault();
      const p = PROSPECTOS.find(x=>x.id===PROSPECTO_ABIERTO);
      if(!p) return;
      await borrarMensajeWhatsapp(a.dataset.borrarMensaje, async ()=>{
        await loadProspectoMensajes(p.telefono);
        renderProspectoModal();
      });
    });
  });
  document.querySelectorAll('[data-prospecto-estatus]').forEach(sel=>{
    sel.addEventListener('change', async ()=>{
      try{
        await api('POST', 'prospectos_update.php', {id: parseInt(sel.dataset.prospectoEstatus), estatus: sel.value});
        await loadProspectos();
        renderViewBody();
        renderProspectoModal();
      }catch(err){ alert('No se pudo actualizar: ' + err.message); }
    });
  });
  document.querySelectorAll('[data-prospecto-pausado]').forEach(chk=>{
    chk.addEventListener('change', async ()=>{
      try{
        await api('POST', 'prospectos_update.php', {id: parseInt(chk.dataset.prospectoPausado), pausado_bot: chk.checked});
        await loadProspectos();
      }catch(err){ alert('No se pudo actualizar: ' + err.message); chk.checked = !chk.checked; }
    });
  });
  document.querySelectorAll('[data-prospecto-asignado]').forEach(sel=>{
    sel.addEventListener('change', async ()=>{
      try{
        await api('POST', 'prospectos_update.php', {id: parseInt(sel.dataset.prospectoAsignado), asignado_a: sel.value ? parseInt(sel.value) : 0});
        await loadProspectos();
        renderViewBody();
        renderProspectoModal();
      }catch(err){ alert('No se pudo turnar: ' + err.message); }
    });
  });
  document.querySelectorAll('[data-prospecto-convertir]').forEach(btn=>{
    btn.addEventListener('click', async ()=>{
      if(!confirm('¿Convertir este prospecto en expediente nuevo?')) return;
      btn.disabled = true;
      try{
        await api('POST', 'prospectos_convertir.php', {id: parseInt(btn.dataset.prospectoConvertir)});
        await Promise.all([refreshBootstrap()]);
        renderViewBody();
        renderProspectoModal();
      }catch(err){ alert('No se pudo convertir: ' + err.message); btn.disabled = false; }
    });
  });
  document.querySelectorAll('[data-prospecto-generar-resumen]').forEach(btn=>{
    btn.addEventListener('click', async ()=>{
      const id = parseInt(btn.dataset.prospectoGenerarResumen);
      btn.disabled = true;
      const textoOriginal = btn.textContent;
      btn.textContent = 'Generando...';
      try{
        const d = await api('POST', 'prospectos_generar_resumen.php', {id});
        const p = PROSPECTOS.find(x=>x.id===id);
        if(p) p.resumen_caso = d.resumen_caso;
        renderProspectoModal();
      }catch(err){
        alert('No se pudo generar el resumen: ' + err.message);
        btn.disabled = false;
        btn.textContent = textoOriginal;
      }
    });
  });
  document.querySelectorAll('[data-bloquear-numero]').forEach(btn=>{
    btn.addEventListener('click', async ()=>{
      const telefono = btn.dataset.bloquearNumero;
      if(!confirm('¿Bloquear este número? El bot va a dejar de contestarle solo -- pero si escribe de nuevo, a ti sí te va a avisar (igual que un reclamo).')) return;
      const motivo = prompt('Motivo del bloqueo (opcional):') || '';
      btn.disabled = true;
      try{
        await api('POST', 'numeros_bloquear.php', {telefono, motivo});
        await loadProspectos();
        renderProspectoModal();
      }catch(err){ alert('No se pudo bloquear: ' + err.message); btn.disabled = false; }
    });
  });
  document.querySelectorAll('[data-desbloquear-numero]').forEach(btn=>{
    btn.addEventListener('click', async ()=>{
      const telefono = btn.dataset.desbloquearNumero;
      if(!confirm('¿Quitar el bloqueo de este número?')) return;
      btn.disabled = true;
      try{
        await api('POST', 'numeros_desbloquear.php', {telefono});
        await loadProspectos();
        renderProspectoModal();
      }catch(err){ alert('No se pudo quitar el bloqueo: ' + err.message); btn.disabled = false; }
    });
  });
  const prospectoImagenInput = document.getElementById('prospectoImagenInput');
  if(prospectoImagenInput){
    prospectoImagenInput.addEventListener('change', async ()=>{
      const file = prospectoImagenInput.files[0];
      if(!file) return;
      const telefono = prospectoImagenInput.dataset.telefono;
      prospectoImagenInput.disabled = true;
      try{
        await apiSubirImagen(telefono, file);
        await loadProspectoMensajes(telefono);
        renderProspectoModal();
      }catch(err){ alert('No se pudo mandar el archivo: ' + err.message); prospectoImagenInput.disabled = false; }
    });
  }
  const prospectoEnviarBtn = document.getElementById('prospectoEnviarBtn');
  if(prospectoEnviarBtn){
    prospectoEnviarBtn.addEventListener('click', async ()=>{
      const input = document.getElementById('prospectoRespuestaInput');
      const texto = input.value.trim();
      if(!texto) return;
      const telefono = prospectoEnviarBtn.dataset.telefono;
      prospectoEnviarBtn.disabled = true;
      try{
        await api('POST', 'prospectos_enviar.php', {telefono, texto});
        await loadProspectoMensajes(telefono);
        renderProspectoModal();
      }catch(err){ alert('No se pudo enviar: ' + err.message); prospectoEnviarBtn.disabled = false; }
    });
    const prospectoRespuestaInput = document.getElementById('prospectoRespuestaInput');
    if(prospectoRespuestaInput){
      prospectoRespuestaInput.addEventListener('keydown', (e)=>{
        if(e.key === 'Enter'){ e.preventDefault(); prospectoEnviarBtn.click(); }
      });
      // Deja el chat ya abajo del todo (mensaje más reciente) en vez de
      // arriba, como en cualquier app de WhatsApp real.
      const scroll = document.querySelector('.modal .chat-scroll');
      if(scroll) scroll.scrollTop = scroll.scrollHeight;
    }
  }
}

// ---------------------------------------------------------------
// Vista "Conversaciones (WhatsApp)" (solo Administrador) — control de
// calidad del bot: todas las conversaciones, califiquen o no como
// prospecto, con estadísticas y un visor de solo lectura de cada hilo.
// ---------------------------------------------------------------
// Barra por día (últimos 14 días) de mensajes entrantes de WhatsApp, para
// comparar a simple vista los días de live contra los días normales.
const DIAS_SEMANA_CORTO = ['dom','lun','mar','mié','jué','vié','sáb'];
function actividadPorDiaHTML(porDia){
  if(!porDia.length) return '';
  const max = Math.max(1, ...porDia.map(d=>d.mensajes));
  const hoy = new Date().toISOString().slice(0,10);
  return `
  <div class="panel" style="margin-bottom:18px;">
    <div class="panel-head"><h3>Actividad de WhatsApp por día</h3><span class="count">últimos 30 días</span></div>
    <div class="panel-body" style="padding:16px 18px;">
      <div style="display:flex; align-items:flex-end; gap:4px; height:140px;">
        ${porDia.map(d=>{
          const fecha = new Date(d.dia + 'T00:00:00');
          const alto = Math.round((d.mensajes / max) * 110) + (d.mensajes>0 ? 4 : 0);
          const esHoy = d.dia === hoy;
          return `
          <div style="flex:1; display:flex; flex-direction:column; align-items:center; justify-content:flex-end; height:100%;" title="${d.mensajes} mensaje(s), ${d.numeros} número(s), ${d.prospectos_nuevos} propuesta(s), ${d.prospectos_contactados} contactado(s), ${d.prospectos_convertidos} convertido(s)">
            <div style="font-size:10px; color:var(--ink); font-weight:700; margin-bottom:2px;">${d.mensajes||''}</div>
            <div style="width:100%; max-width:20px; height:${alto}px; background:${esHoy?'var(--ink)':'#b9c3d6'}; border-radius:4px 4px 0 0;"></div>
            <div style="font-size:9px; color:var(--gray); margin-top:4px; text-align:center;">${DIAS_SEMANA_CORTO[fecha.getDay()]}<br>${fecha.getDate()}</div>
          </div>`;
        }).join("")}
      </div>
      <div style="font-size:11px; color:var(--gray); margin-top:10px;">Pasa el cursor sobre cada barra para ver el detalle del día (mensajes, números distintos, propuestas, contactados y convertidos).</div>
    </div>
  </div>`;
}

// ---------- Embudo del negocio (solo Administrador) ----------
// Live de TikTok → conversaciones nuevas de WhatsApp → pagaron asesoría →
// se volvieron juicio. Ver api/negocio_embudo.php. Las estadísticas del live
// se capturan a mano (TikTok no las da por API), una fila por día
// (api/tiktok_lives_guardar.php, tabla tiktok_lives, migración 073).
let NEGOCIO = null;
let NEGOCIO_PERIODO = 'mes_actual';
let NEGOCIO_DESDE = '';
let NEGOCIO_HASTA = '';
let NEGOCIO_CARGANDO = false;
let NEGOCIO_ERROR = '';
let NEGOCIO_EDITAR = null; // fila de tiktok_lives cargada en el formulario

async function loadNegocioEmbudo(){
  NEGOCIO_CARGANDO = true; NEGOCIO_ERROR = '';
  try{
    const rango = NEGOCIO_PERIODO === 'semana'
      ? rangoPeriodo('semana')
      : rangoPeriodo(NEGOCIO_PERIODO, NEGOCIO_DESDE, NEGOCIO_HASTA);
    NEGOCIO = await api('GET', 'negocio_embudo.php?desde=' + encodeURIComponent(rango.desde) + '&hasta=' + encodeURIComponent(rango.hasta));
  }catch(e){ NEGOCIO = null; NEGOCIO_ERROR = e.message || 'No se pudo cargar el embudo.'; }
  NEGOCIO_CARGANDO = false;
}

function negocioNum(n){ return Number(n||0).toLocaleString('es-MX'); }
function negocioPct(num, den){
  if(!den) return '—';
  const p = num/den*100;
  return (p < 1 ? p.toFixed(2) : p < 10 ? p.toFixed(1) : Math.round(p)) + '%';
}

function negocioEmbudoHTML(){
  const chips = [
    ['semana','Últimos 7 días'], ['mes_actual','Este mes'], ['mes_anterior','Mes anterior'],
    ['anio_actual','Este año'], ['todo','Todo el histórico'], ['personalizado','Personalizado']
  ];
  const chipsHTML = `
    <div class="filters" style="margin:0 0 12px;">
      ${chips.map(([v,label])=>`<div class="chip ${NEGOCIO_PERIODO===v?'active':''}" data-negocio-periodo="${v}">${label}</div>`).join("")}
    </div>
    ${NEGOCIO_PERIODO==='personalizado' ? `
    <div style="display:flex; gap:12px; align-items:end; margin-bottom:12px; flex-wrap:wrap;">
      <div class="field"><label>Desde</label><input type="date" id="negocioDesde" value="${NEGOCIO_DESDE}"></div>
      <div class="field"><label>Hasta</label><input type="date" id="negocioHasta" value="${NEGOCIO_HASTA}"></div>
      <button class="btn" id="negocioAplicarBtn">Aplicar</button>
    </div>` : ''}`;

  if(NEGOCIO_CARGANDO || !NEGOCIO){
    return `<div class="panel"><div class="panel-body" style="padding:16px 18px;">${chipsHTML}
      <div class="notice" style="margin:0;">${NEGOCIO_ERROR ? escapeHTML(NEGOCIO_ERROR) : '<span class="cargando-ola"><span style="animation-delay:0.00s">C</span><span style="animation-delay:0.08s">a</span><span style="animation-delay:0.16s">r</span><span style="animation-delay:0.24s">g</span><span style="animation-delay:0.32s">a</span><span style="animation-delay:0.40s">n</span><span style="animation-delay:0.48s">d</span><span style="animation-delay:0.56s">o</span><span class="cargando-ola-pts"><i style="animation-delay:0.64s"></i><i style="animation-delay:0.72s"></i><i style="animation-delay:0.80s"></i></span></span>'}</div></div></div>`;
  }
  const d = NEGOCIO;
  const live = d.live || {};
  const ases = d.asesorias || {};
  const juicios = d.juicios || [];
  const sinLive = !live.dias_capturados;

  const pasos = [
    {titulo:'Espectadores únicos del live', valor: sinLive ? null : live.espectadores_unicos,
     nota: sinLive ? 'Sin capturar en este periodo — usa el formulario de abajo' : `${negocioNum(live.dias_capturados)} día(s) capturado(s) · ${negocioNum(live.visualizaciones)} visualizaciones`, color:'#2563eb'},
    {titulo:'Personas que escribieron por WhatsApp', valor: d.conversaciones_totales,
     nota:`${negocioNum(d.conversaciones_nuevas)} nuevas · ${negocioNum(Math.max(0,(d.conversaciones_totales||0)-(d.conversaciones_nuevas||0)))} ya habían escrito antes`, color:'#0891b2'},
    {titulo:'Asesorías pagadas', valor: ases.pagos, base: ases.personas,
     nota:`${negocioNum(ases.personas)} persona(s) · ${negocioNum(ases.personas_ya_habian_pagado_antes)} ya habían pagado antes · ${negocioNum(ases.personas_pagaron_varias_en_periodo)} pagaron 2+ veces en el periodo · ${fmtMoney(ases.ingreso)}`, color:'#16a34a'},
    {titulo:'Se volvieron juicio', valor: juicios.length,
     nota:'Expediente dado de alta con su mismo teléfono, después del pago', color:'#b45309'},
  ];
  const anchos = [100, 82, 64, 46];
  const embudo = pasos.map((p,i)=>{
    // Se compara persona contra persona (una misma persona puede pagar varias asesorías).
    const prev = i>0 ? (pasos[i-1].base ?? pasos[i-1].valor) : null;
    const actual = p.base ?? p.valor;
    const conv = i>0 ? `<div style="text-align:center; font-size:12px; color:var(--gray); margin:4px 0;">▼ ${(prev===null||actual===null)?'—':negocioPct(actual, prev)} de las personas pasa a esta etapa</div>` : '';
    return `${conv}
      <div style="width:${anchos[i]}%; margin:0 auto; background:${p.color}; color:#fff; border-radius:10px; padding:12px 16px; text-align:center;">
        <div style="font-size:26px; font-weight:800;">${p.valor===null?'—':negocioNum(p.valor)}</div>
        <div style="font-size:14px; font-weight:700;">${p.titulo}</div>
        <div style="font-size:11px; opacity:.9; margin-top:2px;">${p.nota}</div>
      </div>`;
  }).join('');

  const ingresoTotal = (ases.ingreso||0) + (d.documentos?.ingreso||0) + (d.cursos?.ingreso||0);
  const resumen = `
    <div style="display:grid; grid-template-columns:repeat(auto-fit,minmax(150px,1fr)); gap:10px; margin-top:16px;">
      <div class="notice" style="margin:0;"><div style="font-size:11px; color:var(--gray);">Del live a juicio</div><div style="font-size:20px; font-weight:800;">${sinLive?'—':negocioPct(juicios.length, live.espectadores_unicos)}</div></div>
      <div class="notice" style="margin:0;"><div style="font-size:11px; color:var(--gray);">De WhatsApp a asesoría (personas)</div><div style="font-size:20px; font-weight:800;">${negocioPct(ases.personas, d.conversaciones_totales)}</div></div>
      <div class="notice" style="margin:0;"><div style="font-size:11px; color:var(--gray);">De asesoría a juicio (personas)</div><div style="font-size:20px; font-weight:800;">${negocioPct(juicios.length, ases.personas)}</div></div>
      <div class="notice" style="margin:0;"><div style="font-size:11px; color:var(--gray);">Documentos $49</div><div style="font-size:20px; font-weight:800;">${negocioNum(d.documentos?.cantidad)}</div><div style="font-size:11px;">${fmtMoney(d.documentos?.ingreso||0)}</div></div>
      <div class="notice" style="margin:0;"><div style="font-size:11px; color:var(--gray);">Cursos</div><div style="font-size:20px; font-weight:800;">${negocioNum(d.cursos?.cantidad)}</div><div style="font-size:11px;">${fmtMoney(d.cursos?.ingreso||0)}</div></div>
      <div class="notice" style="margin:0;"><div style="font-size:11px; color:var(--gray);">Ingreso por bot (asesorías + documentos + cursos)</div><div style="font-size:20px; font-weight:800;">${fmtMoney(ingresoTotal)}</div></div>
    </div>
    <div style="font-size:11px; color:var(--gray); margin-top:10px;">Cada live se compara con lo que generó: todo lo que llega (WhatsApp y pagos) desde las ${d.hora_corte||20}:00 del día del live hasta que empieza el siguiente live. Si un día no hubo live (por ejemplo sábado y domingo), lo de ese día se le cuenta al último live, hasta ${d.dias_arrastre||3} días atrás. Por eso es importante capturar TODOS los lives: un live sin capturar se le suma al anterior.</div>
    <div style="font-size:11px; color:var(--gray); margin-top:6px;">"Se volvieron juicio" cuenta a las personas que pagaron asesoría en este periodo; las asesorías muy recientes todavía pueden convertirse en juicio más adelante, así que este número sube con el tiempo.</div>`;

  // ¿De dónde llegan? Cada canal tiene su link de WhatsApp con un mensaje ya
  // escrito; se muestran solo los canales que ya trajeron gente.
  const canales = (d.canales || []).filter(c => c.conversaciones_nuevas > 0);
  const soloDirecto = canales.length <= 1 && (!canales.length || canales[0].canal === 'directo');
  const tablaCanales = `
    <div style="overflow-x:auto;"><table>
      <thead><tr><th>Canal</th><th>Conversaciones nuevas</th><th>Pagaron asesoría</th><th>Conversión</th></tr></thead>
      <tbody>${!canales.length ? `<tr><td colspan="4" class="empty">Sin conversaciones nuevas en este periodo.</td></tr>` : canales.map(c=>`<tr>
        <td>${escapeHTML(c.nombre)}</td><td>${negocioNum(c.conversaciones_nuevas)}</td><td>${negocioNum(c.pagaron_asesoria)}</td>
        <td>${negocioPct(c.pagaron_asesoria, c.conversaciones_nuevas)}</td></tr>`).join('')}</tbody>
    </table></div>
    ${soloDirecto ? `<div style="font-size:11px; color:var(--gray); padding:10px 16px;">Cuando uses un link de WhatsApp distinto por canal (perfil de TikTok, videos, página web, Google Maps), aquí se separa solo cuánta gente llega por cada uno y cuántos pagan.</div>` : ''}`;

  const e = NEGOCIO_EDITAR || {};
  const hoyISO = isoDate(new Date());
  const v = (k)=> e[k]===null || e[k]===undefined ? '' : e[k];
  const formLive = !d.tabla_lives_existe
    ? `<div class="notice" style="margin:0;">Falta correr la migración <b>073_tiktok_lives_estadisticas.sql</b> en phpMyAdmin para poder capturar las estadísticas del live.</div>`
    : `
      <div style="font-size:12px; color:var(--gray); margin-bottom:10px;">Copia los datos de TikTok Live Center → Estadísticas, pasando el cursor sobre cada día de la gráfica. Si ya capturaste ese día, se reemplaza.</div>
      <div style="display:grid; grid-template-columns:repeat(auto-fit,minmax(160px,1fr)); gap:10px;">
        <div class="field"><label>Fecha</label><input type="date" id="liveFecha" value="${escapeHTML(v('fecha')||hoyISO)}"></div>
        <div class="field"><label>Espectadores únicos *</label><input type="number" min="0" id="liveUnicos" value="${v('espectadores_unicos')}"></div>
        <div class="field"><label>Visualizaciones</label><input type="number" min="0" id="liveVis" value="${v('visualizaciones')}"></div>
        <div class="field"><label>Espectadores activos</label><input type="number" min="0" id="liveActivos" value="${v('espectadores_activos')}"></div>
        <div class="field"><label>Duración media de visualización (min)</label><input type="number" min="0" step="0.01" id="liveDurMedia" value="${v('duracion_media_min')}"></div>
        <div class="field"><label>Pico de espectadores simultáneos</label><input type="number" min="0" id="livePico" value="${v('pico_simultaneos')}"></div>
        <div class="field"><label>Media de espectadores simultáneos</label><input type="number" min="0" id="liveMedia" value="${v('media_simultaneos')}"></div>
        <div class="field"><label>Duración del live (min)</label><input type="number" min="0" id="liveDuracion" value="${v('duracion_live_min')}"></div>
      </div>
      <div class="field" style="margin-top:10px;"><label>Notas (tema del live, invitado, etc.)</label><input type="text" maxlength="255" id="liveNotas" value="${escapeHTML(String(v('notas')))}"></div>
      <div style="display:flex; gap:8px; margin-top:10px; flex-wrap:wrap;">
        <button class="btn" id="liveGuardarBtn">Guardar día</button>
        ${NEGOCIO_EDITAR ? `<button class="btn secondary" id="liveCancelarBtn">Cancelar edición</button>` : ''}
      </div>`;

  const lives = d.lives || [];
  const tablaLives = !lives.length ? '' : `
    <div style="overflow-x:auto; margin-top:14px;"><table>
      <thead><tr><th>Fecha</th><th>Únicos</th><th>Visualizaciones</th><th>Activos</th><th>Dur. media</th><th>Pico</th><th>Media simult.</th><th>Duración live</th><th>Notas</th><th></th></tr></thead>
      <tbody>${lives.map((l,i)=>`<tr>
        <td>${fmtDate(l.fecha)}</td><td>${negocioNum(l.espectadores_unicos)}</td><td>${negocioNum(l.visualizaciones)}</td>
        <td>${negocioNum(l.espectadores_activos)}</td><td>${l.duracion_media_min===null?'—':l.duracion_media_min+' min'}</td>
        <td>${l.pico_simultaneos===null?'—':negocioNum(l.pico_simultaneos)}</td><td>${l.media_simultaneos===null?'—':negocioNum(l.media_simultaneos)}</td>
        <td>${l.duracion_live_min===null?'—':l.duracion_live_min+' min'}</td><td>${escapeHTML(l.notas||'')}</td>
        <td style="white-space:nowrap;"><button class="btn secondary" data-live-editar="${i}">Editar</button> <button class="btn secondary" data-live-borrar="${escapeHTML(l.fecha)}">Borrar</button></td>
      </tr>`).join('')}</tbody></table></div>`;

  const filas = (d.por_dia||[]).filter(x=>x.live_capturado || x.conversaciones_nuevas || x.asesorias_pagadas || x.documentos_pagados || x.cursos_pagados).slice().reverse();
  const tablaDias = `
    <div style="overflow-x:auto;"><table>
      <thead><tr><th>Live del día</th><th>Únicos live</th><th>WhatsApp nuevos</th><th>Asesorías pagadas</th><th>Documentos</th><th>Cursos</th></tr></thead>
      <tbody>${!filas.length ? `<tr><td colspan="6" class="empty">Sin actividad en este periodo.</td></tr>` : filas.map(x=>`<tr>
        <td>${fmtDate(x.dia)}</td><td>${x.live_capturado?negocioNum(x.espectadores_unicos):'—'}</td><td>${x.conversaciones_nuevas}</td>
        <td>${x.asesorias_pagadas}</td><td>${x.documentos_pagados}</td><td>${x.cursos_pagados}</td></tr>`).join('')}</tbody>
    </table></div>`;

  const tablaJuicios = `
    <div style="overflow-x:auto;"><table>
      <thead><tr><th>Cliente vs demandado</th><th>Expediente</th><th>Pagó asesoría</th><th>Alta del expediente</th><th>Días entre</th></tr></thead>
      <tbody>${!juicios.length ? `<tr><td colspan="5" class="empty">Todavía ninguna asesoría de este periodo se ha vuelto juicio.</td></tr>` : juicios.map(j=>`<tr data-id="${j.expediente_id}" style="cursor:pointer;">
        <td>${escapeHTML(j.actor||'')} vs ${escapeHTML(j.demandado||'')}</td><td>${escapeHTML(j.exp||'—')}</td>
        <td>${fmtDate(j.asesoria_pagada_en)}</td><td>${fmtDate(j.expediente_creado_en)}</td><td>${j.dias_entre}</td></tr>`).join('')}</tbody>
    </table></div>`;

  return `
  <div class="panel" style="margin-bottom:18px;">
    <div class="panel-head"><h3>Embudo del negocio</h3><span class="count">${fmtDate(d.desde)} – ${fmtDate(d.hasta)}</span></div>
    <div class="panel-body" style="padding:16px 18px;">${chipsHTML}${embudo}${resumen}</div>
  </div>
  <div class="panel" style="margin-bottom:18px;">
    <div class="panel-head"><h3>¿De dónde llegan?</h3><span class="count">personas que escribieron por primera vez</span></div>
    <div class="panel-body" style="padding:0;">${tablaCanales}</div>
  </div>
  <div class="panel" style="margin-bottom:18px;">
    <div class="panel-head"><h3>${NEGOCIO_EDITAR ? 'Editar estadísticas del live' : 'Capturar estadísticas del live (TikTok)'}</h3></div>
    <div class="panel-body" style="padding:16px 18px;">${formLive}${tablaLives}</div>
  </div>
  <div class="panel" style="margin-bottom:18px;">
    <div class="panel-head"><h3>Juicios que salieron de asesorías de este periodo</h3><span class="count">${juicios.length}</span></div>
    <div class="panel-body" style="padding:0;">${tablaJuicios}</div>
  </div>
  <div class="panel" style="margin-bottom:18px;">
    <div class="panel-head"><h3>Detalle por live</h3><span class="count">WhatsApp y pagos desde las 8 pm del live hasta el siguiente live</span></div>
    <div class="panel-body" style="padding:0;">${tablaDias}</div>
  </div>`;
}

function bindNegocioEmbudo(){
  if(VIEW !== 'negocio') return;
  document.querySelectorAll('.chip[data-negocio-periodo]').forEach(el=>{
    el.addEventListener('click', ()=>{
      NEGOCIO_PERIODO = el.dataset.negocioPeriodo;
      if(NEGOCIO_PERIODO !== 'personalizado') loadNegocioEmbudo().then(renderViewBody);
      renderViewBody();
    });
  });
  const aplicar = document.getElementById('negocioAplicarBtn');
  if(aplicar) aplicar.addEventListener('click', ()=>{
    NEGOCIO_DESDE = document.getElementById('negocioDesde').value;
    NEGOCIO_HASTA = document.getElementById('negocioHasta').value;
    loadNegocioEmbudo().then(renderViewBody); renderViewBody();
  });
  const guardar = document.getElementById('liveGuardarBtn');
  if(guardar) guardar.addEventListener('click', async ()=>{
    const val = id => document.getElementById(id).value;
    if(!val('liveFecha')){ alert('Falta la fecha.'); return; }
    if(val('liveUnicos')===''){ alert('Falta el número de espectadores únicos.'); return; }
    guardar.disabled = true; guardar.textContent = 'Guardando...';
    try{
      await api('POST', 'tiktok_lives_guardar.php', {
        fecha: val('liveFecha'), espectadores_unicos: val('liveUnicos'), visualizaciones: val('liveVis'),
        espectadores_activos: val('liveActivos'), duracion_media_min: val('liveDurMedia'),
        pico_simultaneos: val('livePico'), media_simultaneos: val('liveMedia'),
        duracion_live_min: val('liveDuracion'), notas: val('liveNotas'),
      });
      NEGOCIO_EDITAR = null;
      await loadNegocioEmbudo(); renderViewBody();
    }catch(e){ alert('No se pudo guardar: ' + e.message); guardar.disabled = false; guardar.textContent = 'Guardar día'; }
  });
  const cancelar = document.getElementById('liveCancelarBtn');
  if(cancelar) cancelar.addEventListener('click', ()=>{ NEGOCIO_EDITAR = null; renderViewBody(); });
  document.querySelectorAll('[data-live-editar]').forEach(el=>{
    el.addEventListener('click', ()=>{
      NEGOCIO_EDITAR = (NEGOCIO.lives||[])[Number(el.dataset.liveEditar)] || null;
      renderViewBody(); window.scrollTo({top:0, behavior:'smooth'});
    });
  });
  document.querySelectorAll('[data-live-borrar]').forEach(el=>{
    el.addEventListener('click', async ()=>{
      if(!confirm('¿Borrar las estadísticas del live del ' + fmtDate(el.dataset.liveBorrar) + '?')) return;
      try{ await api('POST', 'tiktok_lives_guardar.php', {fecha: el.dataset.liveBorrar, eliminar: true}); await loadNegocioEmbudo(); renderViewBody(); }
      catch(e){ alert('No se pudo borrar: ' + e.message); }
    });
  });
}

// ---------- Embudo de WhatsApp por fecha (periodo elegible) ----------
let WA_EMBUDO = null;
let WA_EMBUDO_PERIODO = 'mes_actual';
let WA_EMBUDO_DESDE = '';
let WA_EMBUDO_HASTA = '';
let WA_EMBUDO_CARGANDO = false;

async function loadWhatsappEmbudo(){
  WA_EMBUDO_CARGANDO = true;
  try{
    if(WA_EMBUDO_PERIODO === 'live'){
      WA_EMBUDO = await api('GET', 'whatsapp_embudo.php?live=1');
    } else {
      const rango = rangoPeriodo(WA_EMBUDO_PERIODO, WA_EMBUDO_DESDE, WA_EMBUDO_HASTA);
      WA_EMBUDO = await api('GET', 'whatsapp_embudo.php?desde=' + encodeURIComponent(rango.desde) + '&hasta=' + encodeURIComponent(rango.hasta));
    }
  }catch(e){ WA_EMBUDO = null; }
  WA_EMBUDO_CARGANDO = false;
}

// Tabla con el embudo exacto por fecha: cuántos WhatsApps se atendieron,
// de esos cuántos se volvieron propuesta (prospecto nuevo), cuántos se
// contactaron y cuántos se convirtieron a clientes — "contactados" y
// "convertidos" son acumulativos (un convertido también cuenta como
// contactado), igual que un embudo normal. El periodo se elige con los
// mismos chips que "Ingresos por periodo", jalando del servidor solo el
// rango pedido (no depende de los 30 días fijos de la gráfica de arriba).
function whatsappEmbudoHTML(){
  const chips = [
    ['live','🎥 Live de hoy (desde 8 pm)'],
    ['mes_actual','Este mes'], ['mes_anterior','Mes anterior'], ['anio_actual','Este año'],
    ['todo','Todo el histórico'], ['personalizado','Personalizado']
  ];
  const chipsHTML = `
    <div class="filters" style="margin:0 0 12px;">
      ${chips.map(([v,label])=>`<div class="chip ${WA_EMBUDO_PERIODO===v?'active':''}" data-embudo-periodo="${v}">${label}</div>`).join("")}
    </div>
    ${WA_EMBUDO_PERIODO==='personalizado' ? `
    <div style="display:flex; gap:12px; align-items:end; margin-bottom:12px;">
      <div class="field"><label>Desde</label><input type="date" id="embudoDesde" value="${WA_EMBUDO_DESDE}"></div>
      <div class="field"><label>Hasta</label><input type="date" id="embudoHasta" value="${WA_EMBUDO_HASTA}"></div>
      <button class="btn" id="embudoAplicarBtn">Aplicar</button>
    </div>` : ''}`;

  if(WA_EMBUDO_CARGANDO || !WA_EMBUDO){
    return `
    <div class="panel" style="margin-bottom:18px;">
      <div class="panel-head"><h3>Embudo de WhatsApp por fecha</h3></div>
      <div class="panel-body" style="padding:16px 18px;">
        ${chipsHTML}
        <div class="notice" style="margin:0;"><span class="cargando-ola"><span style="animation-delay:0.00s">C</span><span style="animation-delay:0.08s">a</span><span style="animation-delay:0.16s">r</span><span style="animation-delay:0.24s">g</span><span style="animation-delay:0.32s">a</span><span style="animation-delay:0.40s">n</span><span style="animation-delay:0.48s">d</span><span style="animation-delay:0.56s">o</span><span class="cargando-ola-pts"><i style="animation-delay:0.64s"></i><i style="animation-delay:0.72s"></i><i style="animation-delay:0.80s"></i></span></span></div>
      </div>
    </div>`;
  }

  // (19-dic-2026, pedido del Lic.) Atendidos, mensajes enviados y ventas; sin Propuestas/Contactados/Convertidos.
  const pesos = n => fmtMoney(n || 0);
  if(WA_EMBUDO.live){
    whatsappEmbudoLiveTimer();
    const t = WA_EMBUDO.totales || {};
    const hora = s => (s || '').slice(11, 16);
    const tarjeta = (num, label, chico) => `<div class="stat-card" style="padding:16px 14px;"><div class="bar"></div><div class="num"${chico?' style="font-size:24px; white-space:nowrap;"':''}>${num}</div><div class="label">${label}</div></div>`;
    return `
  <div class="panel" style="margin-bottom:18px;">
    <div class="panel-head"><h3>Embudo de WhatsApp por fecha</h3><span class="count">${fmtDate(WA_EMBUDO.desde.slice(0,10))} 8:00 pm – ${hora(WA_EMBUDO.hasta)} · se actualiza cada minuto</span></div>
    <div class="panel-body" style="padding:16px 18px;">${chipsHTML}
      <div class="stat-grid" style="grid-template-columns:repeat(auto-fit,minmax(125px,1fr)); margin:0;">
        ${tarjeta(t.numeros ?? 0, 'WhatsApps atendidos')}
        ${tarjeta(t.enviados ?? 0, 'Mensajes enviados')}
        ${tarjeta(t.asesorias ?? 0, 'Asesorías pagadas')}
        ${tarjeta(t.cursos ?? 0, 'Cursos pagados')}
        ${tarjeta(t.documentos ?? 0, 'Documentos $49')}
        ${tarjeta(vpdPesos(t.vendido), 'Vendido', true)}
      </div>
    </div>
  </div>`;
  }
  const porDia = WA_EMBUDO.por_dia || [];
  const filas = porDia.filter(d => d.numeros > 0 || d.enviados > 0 || d.vendido > 0).slice().reverse();
  const totales = porDia.reduce((acc,d)=>({
    numeros: acc.numeros + d.numeros,
    enviados: acc.enviados + d.enviados,
    asesorias: acc.asesorias + d.asesorias,
    cursos: acc.cursos + d.cursos,
    documentos: acc.documentos + d.documentos,
    vendido: acc.vendido + d.vendido,
  }), {numeros:0, enviados:0, asesorias:0, cursos:0, documentos:0, vendido:0});

  return `
  <div class="panel" style="margin-bottom:18px;">
    <div class="panel-head"><h3>Embudo de WhatsApp por fecha</h3><span class="count">${fmtDate(WA_EMBUDO.desde)} – ${fmtDate(WA_EMBUDO.hasta)}</span></div>
    <div class="panel-body" style="padding:16px 18px 0;">${chipsHTML}</div>
    <div class="panel-body" style="padding:0;">
      <table><thead><tr><th>Fecha</th><th>WhatsApps atendidos</th><th>Mensajes enviados</th><th>Asesorías pagadas</th><th>Cursos pagados</th><th>Documentos $49</th><th>Vendido</th></tr></thead>
      <tbody>${!filas.length ? `<tr><td colspan="7" class="empty">Sin actividad en este periodo.</td></tr>` : filas.map(d=>`
        <tr>
          <td>${fmtDate(d.dia)}</td>
          <td>${d.numeros}</td>
          <td>${d.enviados}</td>
          <td>${d.asesorias}</td>
          <td>${d.cursos}</td>
          <td>${d.documentos}</td>
          <td>${pesos(d.vendido)}</td>
        </tr>`).join("")}
      </tbody>
      ${filas.length ? `<tfoot><tr style="font-weight:700;">
        <td>Total del periodo</td>
        <td>${totales.numeros}</td>
        <td>${totales.enviados}</td>
        <td>${totales.asesorias}</td>
        <td>${totales.cursos}</td>
        <td>${totales.documentos}</td>
        <td>${pesos(totales.vendido)}</td>
      </tr></tfoot>` : ''}
      </table>
    </div>
  </div>`;
}

// (19-dic-2026) En "Live de hoy" la tabla se recarga sola cada minuto mientras sigue abierta esa pantalla.
let WA_EMBUDO_LIVE_TIMER = null;
function whatsappEmbudoLiveTimer(){
  if(WA_EMBUDO_LIVE_TIMER) return;
  WA_EMBUDO_LIVE_TIMER = setInterval(()=>{
    if(WA_EMBUDO_PERIODO !== 'live' || VIEW !== 'conversaciones'){
      clearInterval(WA_EMBUDO_LIVE_TIMER); WA_EMBUDO_LIVE_TIMER = null; return;
    }
    if(document.hidden || WA_EMBUDO_CARGANDO) return;
    loadWhatsappEmbudo().then(()=>{ if(VIEW === 'conversaciones' && WA_EMBUDO_PERIODO === 'live') renderViewBody(); });
  }, 60000);
}

function conversacionesHTML(){
  const s = CONVERSACIONES_STATS || {};
  const statsHTML = `
  <div class="stat-grid" style="grid-template-columns:repeat(5,1fr); margin-bottom:18px;">
    <div class="stat-card"><div class="bar"></div><div class="num">${s.entrantes_hoy ?? '—'}</div><div class="label">Mensajes entrantes hoy</div></div>
    <div class="stat-card"><div class="bar"></div><div class="num">${s.entrantes_semana ?? '—'}</div><div class="label">Mensajes entrantes (últimos 7 días)</div></div>
    <div class="stat-card"><div class="bar"></div><div class="num">${s.conversaciones_totales ?? '—'}</div><div class="label">Conversaciones totales (números distintos)</div></div>
    <div class="stat-card"><div class="bar"></div><div class="num">${s.conversaciones_nuevas_hoy ?? '—'}</div><div class="label">Conversaciones nuevas hoy</div></div>
    <div class="stat-card ok"><div class="bar"></div><div class="num">${s.tasa_conversion!=null? s.tasa_conversion+'%':'—'}</div><div class="label">Calificaron como prospecto (${s.total_prospectos ?? 0} de ${s.conversaciones_totales ?? 0})</div></div>
  </div>
  ${(s.sin_responder > 0 || REINTENTO_EN_PROGRESO) ? `
  <div class="notice" style="display:flex; align-items:center; justify-content:space-between; gap:12px; flex-wrap:wrap; margin-bottom:18px; margin-top:0;">
    <div>${REINTENTO_EN_PROGRESO ? escapeHTML(REINTENTO_PROGRESO_TXT) : `<strong>${s.sin_responder}</strong> conversación${s.sin_responder===1?'':'es'} se quedaron sin respuesta real (falló la IA) y ${s.sin_responder===1?'puede':'pueden'} reintentarse ahora.`}</div>
    <button class="btn" id="reintentarLoteBtn" ${REINTENTO_EN_PROGRESO?'disabled':''}>${REINTENTO_EN_PROGRESO ? 'Reintentando...' : 'Reintentar respuestas fallidas'}</button>
  </div>` : ''}
  ${actividadPorDiaHTML(s.por_dia || [])}
  ${whatsappEmbudoHTML()}`;
  if(!CONVERSACIONES.length){
    return statsHTML + `<div class="panel"><div class="panel-body" style="padding:24px;">
      <div class="notice">Todavía no hay conversaciones registradas del bot de WhatsApp.</div>
    </div></div>`;
  }
  // El buscador del topbar (nombre, teléfono, o texto del último mensaje)
  // no filtraba nada en esta vista — se conectó aquí, igual que ya
  // filtraba en Expedientes y Prospectos.
  const buscando = SEARCH_TERM.trim() !== '';
  const q = SEARCH_TERM.trim().toLowerCase();
  const lista = buscando
    ? CONVERSACIONES.filter(c =>
        (c.telefono||'').toLowerCase().includes(q) ||
        (c.prospecto_nombre||'').toLowerCase().includes(q) ||
        (c.ultimo_texto||'').toLowerCase().includes(q))
    : CONVERSACIONES;
  return statsHTML + `
  <div class="panel">
    <div class="panel-head"><h3>Todas las conversaciones</h3><span class="count">${lista.length}</span></div>
    <div class="panel-body" style="padding:0;">
      ${!lista.length ? `<div class="notice" style="margin:16px;">Ninguna conversación coincide con "${escapeHTML(SEARCH_TERM.trim())}".</div>` : lista.map(c=>{
        const calificado = !!c.prospecto_tipo;
        return `
      <div class="alert-row" style="align-items:flex-start; cursor:pointer; ${CONVERSACION_ABIERTA===c.telefono?'background:var(--parchment);':''}" data-conversacion-abrir="${escapeHTML(c.telefono)}">
        ${calificado ? prospectoTipoBadge(c.prospecto_tipo, c.tiene_asesoria_confirmada, 'flex-shrink:0; margin-top:1px;') : '<span class="badge warn" style="flex-shrink:0; margin-top:1px;">Sin calificar</span>'}
        ${c.fallo ? '<span class="badge crit" style="flex-shrink:0; margin-top:1px;">Falló</span>' : ''}
        <div class="alert-info">
          <div class="name">${escapeHTML(c.prospecto_nombre || c.telefono)}</div>
          <div class="meta">${c.ultima_direccion==='entrante'?'Cliente: ':'Bot/Tú: '}${escapeHTML(truncate(c.ultimo_texto||'',90))}</div>
        </div>
        <span class="badge" style="flex-shrink:0; margin-top:1px;">${c.total_mensajes} mensaje${c.total_mensajes===1?'':'s'}</span>
        <div style="flex-shrink:0; font-size:11px; color:var(--gray); text-align:right;">${fmtFechaHora(c.ultimo_mensaje)}</div>
      </div>`;}).join("")}
    </div>
  </div>
  `;
}

// ---------------------------------------------------------------
// "Resumen ejecutivo (bot)" — análisis con IA de todas las conversaciones
// de WhatsApp (temas comunes, por qué no califican, oportunidades), para
// que el despacho (o quien lo asesore en optimizar el bot) lo lea directo
// desde el sistema en vez de tener que pedirlo por fuera. Se guarda cada
// uno generado para llevar historial.
// ---------------------------------------------------------------
// Conversión muy básica de markdown a HTML — el reporte lo redacta la IA
// con # encabezados, **negritas** y guiones de lista; aquí solo se pinta
// bien dentro del sistema (esto NO es el formato de WhatsApp, es un
// reporte interno de solo lectura).
function mdBasicoHTML(md){
  const escapado = escapeHTML(md);
  const lineas = escapado.split('\n');
  let html = '';
  let enLista = false;
  for(const linea of lineas){
    const esItem = /^\s*[-*]\s+/.test(linea);
    if(esItem && !enLista){ html += '<ul style="margin:6px 0 10px 0; padding-left:20px;">'; enLista = true; }
    if(!esItem && enLista){ html += '</ul>'; enLista = false; }
    const conNegritas = linea.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    if(/^###\s+/.test(linea)) html += `<h4 style="margin:14px 0 6px 0; font-size:13.5px;">${conNegritas.replace(/^###\s+/,'')}</h4>`;
    else if(/^##\s+/.test(linea)) html += `<h3 style="margin:16px 0 6px 0; font-size:15px; font-family:var(--serif);">${conNegritas.replace(/^##\s+/,'')}</h3>`;
    else if(/^#\s+/.test(linea)) html += `<h2 style="margin:0 0 10px 0; font-size:17px; font-family:var(--serif);">${conNegritas.replace(/^#\s+/,'')}</h2>`;
    else if(esItem) html += `<li style="font-size:13px; margin-bottom:4px;">${conNegritas.replace(/^\s*[-*]\s+/,'')}</li>`;
    else if(linea.trim()==='') html += '<div style="height:6px;"></div>';
    else html += `<div style="font-size:13px; margin-bottom:4px;">${conNegritas}</div>`;
  }
  if(enLista) html += '</ul>';
  return html;
}

function resumenEjecutivoHTML(){
  const chips = [
    ['hoy','Hoy'], ['semana','Última semana'], ['mes_movil','Último mes'],
    ['mes_actual','Este mes'], ['personalizado','Personalizado']
  ];
  return `
  <div style="display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap; margin-bottom:12px;">
    <div class="filters" style="margin:0;">
      ${chips.map(([v,label])=>`<div class="chip ${RESUMEN_EJECUTIVO_PERIODO===v?'active':''}" data-resumen-periodo="${v}">${label}</div>`).join("")}
    </div>
    <button class="btn" id="resumenEjecutivoGenerarBtn" ${RESUMEN_EJECUTIVO_GENERANDO?'disabled':''}>${RESUMEN_EJECUTIVO_GENERANDO ? 'Generando... (puede tardar ~1 min)' : 'Generar resumen de este periodo'}</button>
  </div>
  ${RESUMEN_EJECUTIVO_PERIODO==='personalizado' ? `
  <div style="display:flex; gap:12px; align-items:end; margin-bottom:16px;">
    <div class="field"><label>Desde</label><input type="date" id="resumenEjecutivoDesde" value="${RESUMEN_EJECUTIVO_DESDE}"></div>
    <div class="field"><label>Hasta</label><input type="date" id="resumenEjecutivoHasta" value="${RESUMEN_EJECUTIVO_HASTA}"></div>
  </div>` : ''}
  <div style="font-size:12.5px; color:var(--gray); margin-bottom:16px;">${RESUMENES_EJECUTIVOS.length ? `Último generado: ${fmtFechaHora(RESUMENES_EJECUTIVOS[0].creado_en)} · ${RESUMENES_EJECUTIVOS[0].num_conversaciones} conversaciones` : 'Todavía no se ha generado ningún resumen.'}</div>
  ${!RESUMENES_EJECUTIVOS.length ? `<div class="panel"><div class="panel-body" style="padding:24px;"><div class="notice">Elige el periodo de arriba y dale clic a "Generar resumen" — la IA revisa las conversaciones de ese periodo y arma un reporte de temas comunes, patrones y oportunidades.</div></div></div>` : ''}
  ${RESUMENES_EJECUTIVOS.map((r,i)=>`
  <div class="panel" style="margin-bottom:16px;">
    <div class="panel-head"><h3>${i===0?'Más reciente':'Resumen anterior'} — ${fmtFechaHora(r.creado_en)}</h3>
      <button class="btn secondary" data-resumen-copiar="${r.id}" style="font-size:11px; padding:6px 10px;">Copiar texto</button>
    </div>
    <div style="padding:0 24px; margin-top:-8px; font-size:12px; color:var(--gray);">Periodo: ${r.periodo_desde && r.periodo_hasta ? `${fmtDate(r.periodo_desde)} – ${fmtDate(r.periodo_hasta)}` : 'sin acotar (más recientes)'}</div>
    <div class="panel-body" style="padding:20px 24px;">${mdBasicoHTML(r.contenido)}</div>
  </div>`).join("")}
  `;
}

function bindResumenEjecutivoEvents(){
  document.querySelectorAll('.chip[data-resumen-periodo]').forEach(el=>{
    el.addEventListener('click', ()=>{ RESUMEN_EJECUTIVO_PERIODO = el.dataset.resumenPeriodo; renderViewBody(); });
  });
  const generarBtn = document.getElementById('resumenEjecutivoGenerarBtn');
  if(generarBtn){
    generarBtn.addEventListener('click', async ()=>{
      if(RESUMEN_EJECUTIVO_PERIODO==='personalizado'){
        const desdeEl = document.getElementById('resumenEjecutivoDesde');
        const hastaEl = document.getElementById('resumenEjecutivoHasta');
        RESUMEN_EJECUTIVO_DESDE = desdeEl ? desdeEl.value : '';
        RESUMEN_EJECUTIVO_HASTA = hastaEl ? hastaEl.value : '';
        if(!RESUMEN_EJECUTIVO_DESDE || !RESUMEN_EJECUTIVO_HASTA){ alert('Elige las dos fechas del periodo personalizado.'); return; }
      }
      const rango = rangoPeriodo(RESUMEN_EJECUTIVO_PERIODO, RESUMEN_EJECUTIVO_DESDE, RESUMEN_EJECUTIVO_HASTA);
      RESUMEN_EJECUTIVO_GENERANDO = true;
      renderViewBody();
      try{
        await api('POST', 'resumen_ejecutivo.php', {desde: rango.desde, hasta: rango.hasta});
        await loadResumenesEjecutivos();
      }catch(err){
        alert('No se pudo generar el resumen: ' + err.message);
      }
      RESUMEN_EJECUTIVO_GENERANDO = false;
      renderViewBody();
    });
  }
  document.querySelectorAll('[data-resumen-copiar]').forEach(btn=>{
    btn.addEventListener('click', ()=>{
      const id = parseInt(btn.dataset.resumenCopiar);
      const r = RESUMENES_EJECUTIVOS.find(x=>x.id===id);
      if(!r) return;
      navigator.clipboard.writeText(r.contenido).then(()=>{
        const original = btn.textContent;
        btn.textContent = '¡Copiado!';
        setTimeout(()=>{ btn.textContent = original; }, 1500);
      }).catch(()=> alert('No se pudo copiar. Selecciona el texto manualmente.'));
    });
  });
}

// Arma el texto completo de una tesis (para el botón "Copiar", tanto en la
// lista como en el modal) -- listo para pegar en un escrito.
function jurisprudenciaTextoParaCopiar(registro){
  const t = ((JURISPRUDENCIA_RESULTADO && JURISPRUDENCIA_RESULTADO.tesis) || []).find(x=>x.registro_digital===registro);
  if(!t) return '';
  const meta = [t.instancia, t.epoca, t.fecha_publicacion ? ('Publicación: '+t.fecha_publicacion) : null].filter(Boolean).join(' · ');
  return `[Registro digital: ${t.registro_digital}]\n${t.rubro}\n${meta}\n\n${t.texto_completo}`;
}

function copiarTesisAlPortapapeles(registro, btn){
  const texto = jurisprudenciaTextoParaCopiar(registro);
  if(!texto) return;
  navigator.clipboard.writeText(texto).then(()=>{
    if(!btn) return;
    const original = btn.textContent;
    btn.textContent = '¡Copiado!';
    setTimeout(()=>{ btn.textContent = original; }, 1500);
  }).catch(()=> alert('No se pudo copiar. Selecciona el texto manualmente.'));
}

// La respuesta de la IA menciona cada tesis por su registro digital (se le
// pide explícitamente en el prompt) -- esta función convierte esos números,
// donde aparezcan dentro del texto ya convertido a HTML, en una liga que
// abre esa tesis directo (mismo modal que "Ver texto completo"), para no
// tener que bajar hasta el final a buscarla.
function jurisprudenciaVincularRegistros(html, listaTesis){
  let resultado = html;
  const vistos = new Set();
  (listaTesis||[]).forEach(t=>{
    const num = String(t.registro_digital);
    if(vistos.has(num)) return;
    vistos.add(num);
    const re = new RegExp('\\b' + num + '\\b', 'g');
    resultado = resultado.replace(re, `<a href="javascript:void(0)" data-jurisprudencia-ver="${num}" style="color:var(--brass-dim); font-weight:700; text-decoration:underline; cursor:pointer;" title="Ver esta tesis">${num}</a>`);
  });
  return resultado;
}

function jurisprudenciaHTML(){
  const r = JURISPRUDENCIA_RESULTADO;
  return `
  <div class="panel" style="margin-bottom:16px;">
    <div class="panel-body" style="padding:20px 24px;">
      <div class="notice" style="margin-bottom:14px;">Describe los hechos concretos de tu caso (quién es el patrón, qué prestación o problema hay, qué pasó) — evita preguntas muy generales, entre más específico mejor. Solo cita tesis reales de esta biblioteca, nunca inventa una.</div>
      <textarea id="jurisprudenciaPreguntaInput" placeholder="Describe los hechos de tu caso, entre más detalle mejor (ej. &quot;el trabajador fue despedido pero el patrón argumenta que ya no se presentó a trabajar, sin haberle dado ningún aviso de rescisión por escrito&quot;)..." style="width:100%; min-height:110px; padding:11px 13px; border:1px solid var(--border); border-radius:8px; font-size:14px; font-family:inherit; resize:vertical;">${escapeHTML(JURISPRUDENCIA_PREGUNTA)}</textarea>
      ${dictadoBotonHTML('jurisprudenciaPreguntaInput')}
      <div style="display:flex; justify-content:flex-end; align-items:center; gap:10px; margin-top:10px;">
        <span style="font-size:11.5px; color:var(--gray);">Ctrl+Enter para buscar</span>
        <button class="btn" id="jurisprudenciaBuscarBtn" ${JURISPRUDENCIA_CARGANDO?'disabled':''}>${JURISPRUDENCIA_CARGANDO ? 'Buscando <span class="loading-dots"><span></span><span></span><span></span></span>' : 'Buscar'}</button>
      </div>
      ${JURISPRUDENCIA_CARGANDO ? `<div class="notice" style="margin-top:12px; display:flex; align-items:center; gap:10px;"><span class="loading-dots" style="color:var(--brass);"><span></span><span></span><span></span></span> Revisando la biblioteca de tesis y armando el análisis, puede tardar unos segundos…</div>` : ''}
      ${JURISPRUDENCIA_ERROR ? `<div class="notice" style="margin-top:12px; border-color:var(--red); color:var(--red);">${escapeHTML(JURISPRUDENCIA_ERROR)}</div>` : ''}
    </div>
  </div>
  ${r ? `
  <div class="panel" style="margin-bottom:16px;">
    <div class="panel-head"><h3>Análisis del caso</h3>
      <button class="btn secondary" id="jurisprudenciaCopiarAnalisisBtn" style="font-size:11px; padding:6px 10px;">Copiar análisis</button>
    </div>
    <div class="panel-body" style="padding:20px 24px;">${jurisprudenciaVincularRegistros(mdBasicoHTML(r.respuesta), r.tesis)}</div>
    ${r.tesis.length ? `<div class="notice" style="margin:0 24px 20px 24px;">Dale clic al número de registro de cualquier tesis en el texto de arriba para ver su texto completo y copiarla. Se revisaron ${r.tesis.length} tesis candidatas por palabras clave — no todas necesariamente aparecen mencionadas arriba si la IA las descartó por no aplicar de verdad.</div>` : ''}
  </div>
  ` : ''}
  `;
}

async function buscarJurisprudencia(){
  const input = document.getElementById('jurisprudenciaPreguntaInput');
  const pregunta = (input ? input.value : JURISPRUDENCIA_PREGUNTA).trim();
  if(!pregunta) return;
  JURISPRUDENCIA_PREGUNTA = pregunta;
  JURISPRUDENCIA_CARGANDO = true;
  JURISPRUDENCIA_ERROR = '';
  renderViewBody();
  try{
    JURISPRUDENCIA_RESULTADO = await api('POST', 'jurisprudencia_buscar.php', {pregunta});
  }catch(err){
    JURISPRUDENCIA_ERROR = err.message;
    JURISPRUDENCIA_RESULTADO = null;
  }
  JURISPRUDENCIA_CARGANDO = false;
  renderViewBody();
}

function bindJurisprudenciaEvents(){
  const buscarBtn = document.getElementById('jurisprudenciaBuscarBtn');
  if(buscarBtn) buscarBtn.addEventListener('click', buscarJurisprudencia);
  const input = document.getElementById('jurisprudenciaPreguntaInput');
  if(input){
    input.addEventListener('keydown', (e)=>{
      if(e.key==='Enter' && (e.ctrlKey || e.metaKey)){ e.preventDefault(); buscarJurisprudencia(); }
    });
  }
  document.querySelectorAll('[data-jurisprudencia-ver]').forEach(btn=>{
    btn.addEventListener('click', ()=> abrirJurisprudenciaTesisModal(parseInt(btn.dataset.jurisprudenciaVer)));
  });
  const copiarAnalisisBtn = document.getElementById('jurisprudenciaCopiarAnalisisBtn');
  if(copiarAnalisisBtn){
    copiarAnalisisBtn.addEventListener('click', ()=>{
      if(!JURISPRUDENCIA_RESULTADO) return;
      navigator.clipboard.writeText(JURISPRUDENCIA_RESULTADO.respuesta).then(()=>{
        const original = copiarAnalisisBtn.textContent;
        copiarAnalisisBtn.textContent = '¡Copiado!';
        setTimeout(()=>{ copiarAnalisisBtn.textContent = original; }, 1500);
      }).catch(()=> alert('No se pudo copiar. Selecciona el texto manualmente.'));
    });
  }
}

// Texto completo de una tesis consultada — en un modal, igual que el resto
// del sistema, para no perder la respuesta de la IA ni la lista de abajo.
function abrirJurisprudenciaTesisModal(registro){
  JURISPRUDENCIA_TESIS_ABIERTA = registro;
  renderJurisprudenciaTesisModal();
  document.getElementById('modalOverlay').classList.add('show');
}
function cerrarJurisprudenciaTesisModal(){
  document.getElementById('modalOverlay').classList.remove('show');
  document.getElementById('modalOverlay').innerHTML = "";
  JURISPRUDENCIA_TESIS_ABIERTA = null;
}
function renderJurisprudenciaTesisModal(){
  const t = ((JURISPRUDENCIA_RESULTADO && JURISPRUDENCIA_RESULTADO.tesis) || []).find(x=>x.registro_digital===JURISPRUDENCIA_TESIS_ABIERTA);
  if(!t) return;
  const overlay = document.getElementById('modalOverlay');
  overlay.innerHTML = `<div class="modal" style="max-width:720px;">
    <div class="modal-head">
      <button class="close" id="modalClose">&times;</button>
      <h2>${escapeHTML(t.rubro)}</h2>
      <div class="sub">Registro digital: ${t.registro_digital} · ${escapeHTML(t.instancia||'—')} · ${escapeHTML(t.epoca||'—')}</div>
    </div>
    <div class="modal-body" style="padding:20px 24px;">
      <button class="btn secondary" id="jurisprudenciaModalCopiarBtn" style="font-size:11px; padding:6px 12px; margin-bottom:14px;">Copiar tesis</button>
      <div style="white-space:pre-wrap; font-size:13px; line-height:1.5;">${escapeHTML(t.texto_completo)}</div>
    </div>
  </div>`;
  document.getElementById('modalClose').addEventListener('click', cerrarJurisprudenciaTesisModal);
  document.getElementById('jurisprudenciaModalCopiarBtn').addEventListener('click', (e)=> copiarTesisAlPortapapeles(t.registro_digital, e.target));
}

// Detalle de una conversación — se muestra en un modal (ver
// abrirConversacionModal/renderConversacionModal) para poder abrirlo con un
// clic sin importar en qué parte de la lista esté la fila, sin tener que
// bajar entre decenas de conversaciones para verlo.
function conversacionDetalleHTML(c){
  const r = CONVERSACION_RESUMEN;
  return `
      <div style="display:flex; gap:10px; flex-wrap:wrap; align-items:center; margin-bottom:14px;">
        ${c.prospecto_tipo ? prospectoTipoBadge(c.prospecto_tipo, c.tiene_asesoria_confirmada) : `<span class="badge warn">Sin calificar como prospecto</span>`}
        ${c.asignado_nombre ? `<span class="badge ok">Turnado a ${escapeHTML(c.asignado_nombre)}</span>` : ""}
        ${c.expediente_id ? `<span class="badge ok">Convertido en expediente</span>` : ""}
        ${c.fallo ? `<span class="badge crit">La IA no pudo contestar el último mensaje</span> <button class="btn secondary" id="conversacionReintentarBtn" data-telefono="${escapeHTML(c.telefono)}" style="font-size:11px; padding:5px 10px;">Reintentar esta conversación</button>` : ""}
      </div>
      <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center; margin-bottom:14px;">
        ${!c.prospecto_tipo ? `
          <button class="btn secondary" data-marcar-prospecto="despido" data-telefono="${escapeHTML(c.telefono)}" style="font-size:11px; padding:6px 12px;">Marcar como prospecto de despido</button>
          <button class="btn secondary" data-marcar-prospecto="asesoria_paga" data-telefono="${escapeHTML(c.telefono)}" style="font-size:11px; padding:6px 12px;">Marcar como asesoría de pago</button>
        ` : (!c.expediente_id && c.prospecto_estatus !== 'nuevo' ? `
          <button class="btn secondary" data-marcar-prospecto="${escapeHTML(c.prospecto_tipo)}" data-telefono="${escapeHTML(c.telefono)}" style="font-size:11px; padding:6px 12px;">Reactivar como pendiente en Prospectos</button>
        ` : "")}
      </div>
      <div style="display:flex; gap:10px; flex-wrap:wrap; align-items:center; margin-bottom:14px;">
        ${c.prospecto_id ? `
        <select data-prospecto-estatus="${c.prospecto_id}" style="padding:7px 10px; border:1px solid var(--border); border-radius:8px; font-size:12px;">
          ${Object.keys(PROSPECTO_ESTATUS_LABEL).map(k=>`<option value="${k}" ${c.prospecto_estatus===k?'selected':''}>${PROSPECTO_ESTATUS_LABEL[k]}</option>`).join("")}
        </select>
        ` : ""}
        <label style="display:flex; align-items:center; gap:6px; font-size:12px; color:var(--gray);">
          <input type="checkbox" data-conversacion-pausada="${escapeHTML(c.telefono)}" ${c.pausado_bot?'checked':''}> Bot pausado (suspender respuestas automáticas)
        </label>
        ${c.bloqueado
          ? `<button class="btn secondary" data-desbloquear-numero="${escapeHTML(c.telefono)}" style="font-size:11px; padding:6px 10px; color:var(--danger, #b3261e);">🚫 Bloqueado — quitar bloqueo</button>`
          : `<button class="btn secondary" data-bloquear-numero="${escapeHTML(c.telefono)}" style="font-size:11px; padding:6px 10px;">Bloquear número</button>`
        }
      </div>
      <div style="background:var(--parchment); border-radius:8px; padding:12px 14px; margin-bottom:14px;">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; margin-bottom:6px;">
          <div style="font-size:10.5px; text-transform:uppercase; letter-spacing:.06em; color:var(--gray);">Resumen (IA) — para revisar cómo va contestando el bot</div>
          <button class="btn secondary" id="conversacionResumenBtn" data-telefono="${escapeHTML(c.telefono)}" style="font-size:11px; padding:5px 10px;">${r ? 'Actualizar resumen' : 'Generar resumen'}</button>
        </div>
        <div id="conversacionResumenTexto" style="font-size:13px; color:var(--ink); white-space:pre-wrap;">${r ? escapeHTML(r.resumen) : 'Sin generar todavía. Dale clic a "Generar resumen".'}</div>
        ${r ? `<div style="font-size:10.5px; color:var(--gray); margin-top:6px;">Generado el ${fmtFechaHora(r.generado_en)} con ${r.mensajes_contados} mensaje(s)${r.mensajes_contados !== c.total_mensajes ? ' — hay mensajes nuevos desde entonces, considera actualizarlo' : ''}.</div>` : ''}
      </div>
      <div class="chat-scroll" style="border:1px solid var(--border); border-radius:8px; padding:12px; background:var(--parchment);">
        ${CONVERSACION_MENSAJES.length ? CONVERSACION_MENSAJES.map(m=>`
          <div style="margin-bottom:10px; text-align:${m.direccion==='entrante'?'left':'right'};">
            <div style="display:inline-block; max-width:80%; padding:8px 12px; border-radius:10px; font-size:13px; background:${m.direccion==='entrante'?'#fff':'var(--ink)'}; color:${m.direccion==='entrante'?'var(--ink)':'#fff'}; text-align:left;">
              ${mensajeContenidoHTML(m)}
              <div style="font-size:10px; opacity:.6; margin-top:3px;">${mensajeMetaHTML(m, 'Humano')}</div>
            </div>
          </div>`).join("") : `<div class="notice">Sin mensajes.</div>`}
      </div>
      <div style="display:flex; gap:8px; margin-top:12px;">
        <input type="text" id="conversacionRespuestaInput" placeholder="Escribe una respuesta por WhatsApp..." style="flex:1; padding:9px 11px; border:1px solid var(--border); border-radius:8px; font-size:16px;">
        <button class="btn" id="conversacionEnviarBtn" data-telefono="${escapeHTML(c.telefono)}">Enviar</button>
        <label class="btn secondary" style="padding:9px 12px; cursor:pointer;" title="Mandar una imagen o PDF (ej. comprobante de devolución, cálculo)">
          📎<input type="file" accept="image/jpeg,image/png,image/webp,application/pdf" id="conversacionImagenInput" data-telefono="${escapeHTML(c.telefono)}" style="display:none;">
        </label>
      </div>
  `;
}

// Abre el detalle de una conversación en un modal (en vez de tener que
// desplazarse hasta el fondo de la lista) — así queda encima de la pantalla
// sin importar en qué fila se dio clic.
function abrirConversacionModal(telefono){
  CONVERSACION_ABIERTA = telefono;
  renderConversacionModal();
  document.getElementById('modalOverlay').classList.add('show');
}

function cerrarConversacionModal(){
  closeModal();
  CONVERSACION_ABIERTA = null;
}

function renderConversacionModal(){
  const c = CONVERSACIONES.find(x=>x.telefono===CONVERSACION_ABIERTA);
  if(!c) return;
  const overlay = document.getElementById('modalOverlay');
  overlay.innerHTML = `<div class="modal" style="max-width:1040px;">
    <div class="modal-head">
      <button class="close" id="modalClose">&times;</button>
      <h2>${escapeHTML(c.prospecto_nombre || c.telefono)}</h2>
      <div class="sub">${escapeHTML(c.telefono)}</div>
    </div>
    <div class="modal-body">${conversacionDetalleHTML(c)}</div>
  </div>`;
  document.getElementById('modalClose').addEventListener('click', cerrarConversacionModal);
  overlay.addEventListener('click', (e)=>{ if(e.target===overlay) cerrarConversacionModal(); });
  bindConversacionModalEvents();
  const scroll = overlay.querySelector('.chat-scroll');
  if(scroll) scroll.scrollTop = scroll.scrollHeight;
}

function bindConversacionModalEvents(){
  document.querySelectorAll('[data-prospecto-estatus]').forEach(sel=>{
    sel.addEventListener('change', async ()=>{
      try{
        await api('POST', 'prospectos_update.php', {id: parseInt(sel.dataset.prospectoEstatus), estatus: sel.value});
        await loadConversaciones();
        renderConversacionModal();
      }catch(err){ alert('No se pudo actualizar: ' + err.message); }
    });
  });
  document.querySelectorAll('[data-conversacion-pausada]').forEach(chk=>{
    chk.addEventListener('change', async ()=>{
      try{
        await api('POST', 'whatsapp_conversacion_pausar.php', {telefono: chk.dataset.conversacionPausada, pausado_bot: chk.checked});
        await loadConversaciones();
        renderConversacionModal();
      }catch(err){ alert('No se pudo actualizar: ' + err.message); chk.checked = !chk.checked; }
    });
  });
  document.querySelectorAll('[data-bloquear-numero]').forEach(btn=>{
    btn.addEventListener('click', async ()=>{
      const telefono = btn.dataset.bloquearNumero;
      if(!confirm('¿Bloquear este número? El bot va a dejar de contestarle solo -- pero si escribe de nuevo, a ti sí te va a avisar (igual que un reclamo).')) return;
      const motivo = prompt('Motivo del bloqueo (opcional):') || '';
      btn.disabled = true;
      try{
        await api('POST', 'numeros_bloquear.php', {telefono, motivo});
        await loadConversaciones();
        renderConversacionModal();
      }catch(err){ alert('No se pudo bloquear: ' + err.message); btn.disabled = false; }
    });
  });
  document.querySelectorAll('[data-desbloquear-numero]').forEach(btn=>{
    btn.addEventListener('click', async ()=>{
      const telefono = btn.dataset.desbloquearNumero;
      if(!confirm('¿Quitar el bloqueo de este número?')) return;
      btn.disabled = true;
      try{
        await api('POST', 'numeros_desbloquear.php', {telefono});
        await loadConversaciones();
        renderConversacionModal();
      }catch(err){ alert('No se pudo quitar el bloqueo: ' + err.message); btn.disabled = false; }
    });
  });
  const conversacionImagenInput = document.getElementById('conversacionImagenInput');
  if(conversacionImagenInput){
    conversacionImagenInput.addEventListener('change', async ()=>{
      const file = conversacionImagenInput.files[0];
      if(!file) return;
      const telefono = conversacionImagenInput.dataset.telefono;
      conversacionImagenInput.disabled = true;
      try{
        await apiSubirImagen(telefono, file);
        await loadConversacionMensajes(telefono);
        renderConversacionModal();
      }catch(err){ alert('No se pudo mandar el archivo: ' + err.message); conversacionImagenInput.disabled = false; }
    });
  }
  document.querySelectorAll('[data-borrar-mensaje]').forEach(a=>{
    a.addEventListener('click', async (e)=>{
      e.preventDefault();
      const telefono = CONVERSACION_ABIERTA;
      if(!telefono) return;
      await borrarMensajeWhatsapp(a.dataset.borrarMensaje, async ()=>{
        await loadConversacionMensajes(telefono);
        renderConversacionModal();
      });
    });
  });
  const conversacionResumenBtn = document.getElementById('conversacionResumenBtn');
  if(conversacionResumenBtn){
    conversacionResumenBtn.addEventListener('click', async ()=>{
      const telefono = conversacionResumenBtn.dataset.telefono;
      conversacionResumenBtn.disabled = true;
      conversacionResumenBtn.textContent = 'Generando...';
      try{
        await api('POST', 'conversaciones_resumen.php', {telefono});
        await loadConversacionResumen(telefono);
        renderConversacionModal();
      }catch(err){
        alert('No se pudo generar el resumen: ' + err.message);
        conversacionResumenBtn.disabled = false;
        conversacionResumenBtn.textContent = CONVERSACION_RESUMEN ? 'Actualizar resumen' : 'Generar resumen';
      }
    });
  }
  document.querySelectorAll('[data-marcar-prospecto]').forEach(btn=>{
    btn.addEventListener('click', async ()=>{
      const telefono = btn.dataset.telefono;
      const tipo = btn.dataset.marcarProspecto;
      const textoOriginal = btn.textContent;
      btn.disabled = true;
      btn.textContent = 'Guardando...';
      try{
        await api('POST', 'conversaciones_marcar_prospecto.php', {telefono, tipo});
        await loadConversaciones();
        renderConversacionModal();
      }catch(err){
        alert('No se pudo marcar el prospecto: ' + err.message);
        btn.disabled = false;
        btn.textContent = textoOriginal;
      }
    });
  });
  const conversacionReintentarBtn = document.getElementById('conversacionReintentarBtn');
  if(conversacionReintentarBtn){
    conversacionReintentarBtn.addEventListener('click', async ()=>{
      const telefono = conversacionReintentarBtn.dataset.telefono;
      conversacionReintentarBtn.disabled = true;
      conversacionReintentarBtn.textContent = 'Reintentando...';
      try{
        const d = await api('POST', 'conversaciones_reintentar.php', {telefono});
        if(!d.ok){ alert('No se pudo reintentar: ' + d.motivo); }
        await loadConversaciones();
        await Promise.all([loadConversacionMensajes(telefono), loadConversacionResumen(telefono)]);
        renderConversacionModal();
      }catch(err){
        alert('No se pudo reintentar: ' + err.message);
        conversacionReintentarBtn.disabled = false;
        conversacionReintentarBtn.textContent = 'Reintentar esta conversación';
      }
    });
  }
  const conversacionEnviarBtn = document.getElementById('conversacionEnviarBtn');
  if(conversacionEnviarBtn){
    conversacionEnviarBtn.addEventListener('click', async ()=>{
      const input = document.getElementById('conversacionRespuestaInput');
      const texto = input.value.trim();
      if(!texto) return;
      const telefono = conversacionEnviarBtn.dataset.telefono;
      conversacionEnviarBtn.disabled = true;
      try{
        await api('POST', 'prospectos_enviar.php', {telefono, texto});
        await loadConversacionMensajes(telefono);
        renderConversacionModal();
      }catch(err){
        alert('No se pudo enviar: ' + err.message);
        conversacionEnviarBtn.disabled = false;
      }
    });
    const conversacionRespuestaInput = document.getElementById('conversacionRespuestaInput');
    if(conversacionRespuestaInput){
      conversacionRespuestaInput.addEventListener('keydown', (e)=>{
        if(e.key === 'Enter'){ e.preventDefault(); conversacionEnviarBtn.click(); }
      });
    }
  }
}

// ---------------------------------------------------------------
// "Próximas asesorías agendadas" — lo que el bot agendó y cobró solo,
// cruzando la disponibilidad de cada abogado con Mercado Pago. Un abogado
// ve las suyas; el administrador las ve todas.
// ---------------------------------------------------------------
function citasPanelHTML(forzar){
  if(!CITAS.length && !forzar) return "";
  const isAdmin = CURRENT_USER.role === 'Administrador';
  const CITA_ESTADO_BADGE = {confirmada:'ok', pendiente_pago:'warn'};
  const CITA_ESTADO_LABEL = {confirmada:'Pagada', pendiente_pago:'Esperando pago'};
  const ahora = new Date();
  const vencidas = CITAS.filter(c => new Date(`${c.fecha}T${c.hora_inicio}:00`) < ahora);
  return `
  <div class="panel">
    <div class="panel-head"><h3>Próximas asesorías agendadas</h3><span class="count">${CITAS.length}</span></div>
    ${vencidas.length ? `<div class="notice" style="margin:0 16px 12px 16px;"><strong>${vencidas.length}</strong> ya pasó su hora y sigue sin marcarse como atendida — revisa si el cliente recibió su llamada.</div>` : ''}
    <div class="panel-body" style="padding:0;">
      ${CITAS.length ? CITAS.map(c=>{
        const vencida = new Date(`${c.fecha}T${c.hora_inicio}:00`) < ahora;
        return `
      <div class="alert-row" style="align-items:flex-start;">
        <span class="badge ${CITA_ESTADO_BADGE[c.estado]||'closed'}" style="flex-shrink:0; margin-top:1px;">${CITA_ESTADO_LABEL[c.estado]||c.estado}</span>
        ${vencida ? '<span class="badge crit" style="flex-shrink:0; margin-top:1px;">¡Ya pasó!</span>' : ''}
        <div class="alert-info" ${isAdmin?`data-cita-telefono="${escapeHTML(c.telefono)}" data-cita-nombre="${escapeHTML(c.nombre_cliente || '')}" style="cursor:pointer;"`:''}>
          <div class="name">${escapeHTML(c.texto)}</div>
          <div class="meta">${escapeHTML(c.nombre_cliente || c.telefono)} &middot; ${escapeHTML(c.telefono)} &middot; con ${escapeHTML(c.usuario_nombre)}</div>
        </div>
        <div style="flex-shrink:0; font-size:12px; color:var(--gray); text-align:right;">${c.tiene_link_pago ? `$${c.monto.toFixed(0)} MXN` : 'sin link de pago'}</div>
        ${c.estado === 'confirmada' ? `<button class="btn secondary cita-atendida-btn" data-cita-id="${c.id}" style="flex-shrink:0; font-size:11px; padding:6px 10px;">Marcar atendida</button>` : ''}
        ${c.estado === 'confirmada' ? `<button class="btn secondary cita-nocontesto-btn" data-cita-id="${c.id}" title="Le marcaste 2 veces y no contestó" style="flex-shrink:0; font-size:11px; padding:6px 10px;">No contestó</button>` : ''}
        ${c.estado === 'confirmada' ? `<a class="btn secondary" href="api/cita_evidencia.php?id=${c.id}" target="_blank" rel="noopener" onclick="event.stopPropagation()" title="PDF para una reclamación o contracargo de Mercado Pago" style="flex-shrink:0; font-size:11px; padding:6px 10px; text-decoration:none;">📄 Evidencia</a>` : ''}
        <button class="btn secondary cita-cancelar-btn" data-cita-id="${c.id}" style="flex-shrink:0; font-size:11px; padding:6px 10px; color:var(--red); border-color:var(--red);">Cancelar</button>
      </div>`;}).join("") : '<div class="empty">Sin asesorías agendadas por ahora.</div>'}
    </div>
  </div>`;
}

// Abre en una ventana emergente el chat de WhatsApp completo detrás de una
// cita agendada — para revisar qué le contestó el bot sin tener que ir a
// buscar el número en Conversaciones. No depende de que la vista
// "Conversaciones (WhatsApp)" ya se haya cargado antes.
async function abrirCitaConversacionModal(telefono, nombre){
  await loadConversacionMensajes(telefono);
  const overlay = document.getElementById('modalOverlay');
  overlay.innerHTML = `<div class="modal" style="max-width:1040px;">
    <div class="modal-head">
      <button class="close" id="modalClose">&times;</button>
      <h2>${escapeHTML(nombre || telefono)}</h2>
      <div class="sub">${escapeHTML(telefono)}</div>
    </div>
    <div class="modal-body">
      <div class="chat-scroll" style="border:1px solid var(--border); border-radius:8px; padding:12px; background:var(--parchment);">
        ${CONVERSACION_MENSAJES.length ? CONVERSACION_MENSAJES.map(m=>`
          <div style="margin-bottom:10px; text-align:${m.direccion==='entrante'?'left':'right'};">
            <div style="display:inline-block; max-width:80%; padding:8px 12px; border-radius:10px; font-size:13px; background:${m.direccion==='entrante'?'#fff':'var(--ink)'}; color:${m.direccion==='entrante'?'var(--ink)':'#fff'}; text-align:left;">
              ${mensajeContenidoHTML(m)}
              <div style="font-size:10px; opacity:.6; margin-top:3px;">${mensajeMetaHTML(m, 'Humano')}</div>
            </div>
          </div>`).join("") : `<div class="notice">Sin mensajes.</div>`}
      </div>
    </div>
  </div>`;
  document.getElementById('modalClose').addEventListener('click', closeModal);
  overlay.addEventListener('click', (e)=>{ if(e.target===overlay) closeModal(); });
  document.querySelectorAll('[data-borrar-mensaje]').forEach(a=>{
    a.addEventListener('click', async (e)=>{
      e.preventDefault();
      await borrarMensajeWhatsapp(a.dataset.borrarMensaje, async ()=>{
        await abrirCitaConversacionModal(telefono, nombre);
      });
    });
  });
  overlay.classList.add('show');
  const scroll = overlay.querySelector('.chat-scroll');
  if(scroll) scroll.scrollTop = scroll.scrollHeight;
}

// ---------------------------------------------------------------
// "Mi disponibilidad para asesorías" — cada abogado (o administrador que
// también las atienda) define los días y horas de la semana en que puede
// tomar una llamada de asesoría de pago. Es la base para poder ofrecer
// horarios reales desde el bot de WhatsApp más adelante.
//
// Rediseñado 14 nov 2026 (pedido explícito del usuario): la UI vieja
// ("Día" + "Desde"/"Hasta" + "Agregar horario", una fila a la vez) hacía
// tedioso dejarse espacio entre asesorías -- un bloque continuo como
// "11:00-17:00" se parte en citas de 1h pegadas una tras otra sin ningún
// hueco (ver citas_calcular_horarios_disponibles() en citas_helpers.php),
// así que para dejar un espacio libre había que capturar bloques sueltos
// a mano (11:00-12:00, luego 13:00-14:00...). Ahora es una cuadrícula de
// casillas (día x hora, de 9am a 7pm) -- cada hora marcada se guarda como
// su propio bloque de 1h, y dejar una casilla sin marcar entre 2 marcadas
// ya deja el espacio libre solo. Un solo botón "Guardar horarios" manda
// la cuadrícula completa a api/disponibilidad_guardar.php (reemplazo
// total, mismo patrón que Cobros/Pendientes), en vez de una llamada por
// cada horario como antes.
// ---------------------------------------------------------------
const DISPONIBILIDAD_HORAS = [9,10,11,12,13,14,15,16,17,18]; // bloques de 1h, 9am a 7pm
function disponibilidadHoraMarcada(dia, hora){
  const ini = String(hora).padStart(2,'0') + ':00';
  const fin = String(hora+1).padStart(2,'0') + ':00';
  // Cubre tanto las casillas nuevas (siempre bloques de 1h exactos) como
  // cualquier bloque viejo de varias horas seguidas que ya existiera antes
  // de este rediseño (ej. "11:00-17:00" marca las 6 casillas 11..16).
  return DISPONIBILIDAD.some(b => b.dia_semana === dia && b.hora_inicio <= ini && b.hora_fin >= fin);
}
function disponibilidadPanelHTML(){
  const dias = [1,2,3,4,5,6,7];
  return `
  <div class="panel">
    <div class="panel-head" style="cursor:pointer;" data-toggle-disponibilidad>
      <h3>Mi disponibilidad para asesorías</h3>
      <span class="count">${DISPONIBILIDAD.length}</span>
    </div>
    ${DISPONIBILIDAD_ABIERTA ? `
    <div class="panel-body" style="padding:16px 20px;">
      <div class="notice" style="margin-bottom:14px;">Marca las horas en que puedes atender una asesoría telefónica de 1 hora. Deja una casilla sin marcar entre 2 marcadas si quieres dejarte espacio libre entre asesorías. Esto es lo que se va a usar para ofrecer horarios reales a los clientes que agenden.</div>
      <div style="overflow-x:auto;">
      <table id="disponibilidadGrid" style="min-width:560px;">
        <thead><tr><th></th>${dias.map(d=>`<th style="text-align:center;">${DIA_SEMANA_LABEL[d].slice(0,3)}</th>`).join("")}</tr></thead>
        <tbody>
          ${DISPONIBILIDAD_HORAS.map(h=>`
          <tr>
            <td style="white-space:nowrap; font-size:12.5px; color:var(--gray);">${String(h).padStart(2,'0')}:00 – ${String(h+1).padStart(2,'0')}:00</td>
            ${dias.map(d=>`<td style="text-align:center;"><input type="checkbox" class="disponibilidad-check" data-dia="${d}" data-hora="${h}" ${disponibilidadHoraMarcada(d,h)?'checked':''}></td>`).join("")}
          </tr>`).join("")}
        </tbody>
      </table>
      </div>
      <button class="btn" id="guardarDisponibilidadBtn" style="margin-top:14px;">Guardar horarios</button>
    </div>` : ""}
  </div>`;
}

function googleCalendarioSugerenciaCardHTML(s){
  if(s.estado === 'sin_match'){
    // Agregado 15 nov 2026: la IA no encontró con claridad a qué
    // expediente/etapa corresponde -- nunca se puede "aplicar" (no hay
    // etapa sugerida), solo mostrar para que el abogado reconozca de qué
    // se trata (cita personal a ignorar, o un expediente que el match no
    // alcanzó a identificar) y lo descarte.
    return `
      <div class="aviso-card" data-calendario-sugerencia-id="${s.id}">
        <div class="aviso-head">
          <div class="aviso-caso">${escapeHTML(s.calendario_abogado_nombre||'(abogado no identificado)')}</div>
          <div class="aviso-fuente">${escapeHTML(s.nombre_calendario||'Google Calendar')}</div>
        </div>
        <div class="aviso-resumen">🤔 Evento sin identificar — "${escapeHTML(s.titulo_evento)}" (${fmtDate(s.fecha)}${s.hora? ' '+escapeHTML(s.hora.slice(0,5))+' hrs':''}) no coincidió con claridad con ningún expediente activo. Si es un compromiso personal (o el expediente ya no corresponde), descártalo.</div>
        <div class="aviso-actions">
          <button class="btn secondary" data-calendario-sugerencia-descartar="${s.id}" style="padding:6px 12px; font-size:11.5px;">Descartar</button>
        </div>
      </div>`;
  }
  return `
      <div class="aviso-card" data-calendario-sugerencia-id="${s.id}">
        <div class="aviso-head">
          <div data-id="${s.expediente_id}" data-tab="etapas" style="cursor:pointer;">
            <div class="aviso-caso">${escapeHTML(s.expediente_actor)} <span style="color:var(--gray); font-weight:400;">vs</span> ${escapeHTML(truncate(s.expediente_demandado||'—',30))} ${s.expediente_exp? `&middot; Exp. ${escapeHTML(s.expediente_exp)}`:''}</div>
            <div class="aviso-fuente">${escapeHTML(s.nombre_calendario||'Google Calendar')} &middot; ${etapaLabelPorKey(s.etapa_key)}</div>
          </div>
        </div>
        <div class="aviso-resumen">⚠️ Conflicto de fecha — "${escapeHTML(s.titulo_evento)}" dice ${fmtDate(s.fecha)}${s.hora? ' '+escapeHTML(s.hora.slice(0,5))+' hrs':''}, pero esta etapa ya tenía agendado ${s.fecha_actual_programada? fmtDate(s.fecha_actual_programada):'otra fecha'}. ¿Cuál vale?</div>
        <div class="aviso-actions">
          <button class="btn" data-calendario-sugerencia-aplicar="${s.id}" style="padding:6px 12px; font-size:11.5px;">Usar la de Google Calendar</button>
          <button class="btn secondary" data-calendario-sugerencia-descartar="${s.id}" style="padding:6px 12px; font-size:11.5px;">Dejar la que ya tenía</button>
        </div>
      </div>`;
}
function irregularidadCardHTML(i){
  const tipoIcono = i.tipo === 'orden_cronologico' ? '📅' : '🔎';
  return `
      <div class="aviso-card" data-irregularidad-id="${i.id}">
        <div class="aviso-head">
          <div data-id="${i.expediente_id}" data-tab="etapas" style="cursor:pointer;">
            <div class="aviso-caso">${escapeHTML(i.expediente_actor)} <span style="color:var(--gray); font-weight:400;">vs</span> ${escapeHTML(truncate(i.expediente_demandado||'—',30))} ${i.expediente_exp? `&middot; Exp. ${escapeHTML(i.expediente_exp)}`:''}</div>
            <div class="aviso-fuente">${i.etapa_key ? escapeHTML(etapaLabelPorKey(i.etapa_key)) : ''}</div>
          </div>
        </div>
        <div class="aviso-resumen">${tipoIcono} ${escapeHTML(i.motivo)}</div>
        <div class="aviso-actions">
          <button class="btn" data-id="${i.expediente_id}" data-tab="etapas" style="padding:6px 12px; font-size:11.5px;">Corregir</button>
          <button class="btn secondary" data-irregularidad-descartar="${i.id}" style="padding:6px 12px; font-size:11.5px;">Está bien, no es error</button>
        </div>
      </div>`;
}
function preguntasAbogadoHTML(){
  const pendientes = SUPERVISOR_PREGUNTAS.filter(p=>p.estado==='pendiente');
  const historial = SUPERVISOR_PREGUNTAS.filter(p=>p.estado!=='pendiente');
  return `
  <div class="notice" style="margin-bottom:16px; max-width:100%;">Preguntas que el supervisor de IA le hace al abogado a cargo cuando detecta un posible atraso, buscando el dato concreto que falta para seguir el plazo legal — normalmente una fecha. Puedes contestar con texto, o adjuntar una foto/documento (ej. una cédula de notificación) para que la IA lo lea y, si confirma una fecha, llene sola la etapa correspondiente.</div>
  ${IRREGULARIDADES.length ? `
  <div class="panel">
    <div class="panel-head"><h3>⚠️ Posibles irregularidades</h3><span class="count">${IRREGULARIDADES.length}</span></div>
    <div class="panel-body" style="padding:16px 20px;">${IRREGULARIDADES.map(irregularidadCardHTML).join("")}</div>
  </div>` : ''}
  ${(()=>{
    const conflictos = GOOGLE_CALENDARIO_SUGERENCIAS.filter(s=>s.estado==='pendiente');
    const sinMatch = GOOGLE_CALENDARIO_SUGERENCIAS.filter(s=>s.estado==='sin_match');
    return `
  ${conflictos.length ? `
  <div class="panel">
    <div class="panel-head"><h3>📅 Conflictos de fecha en tu Google Calendar</h3><span class="count">${conflictos.length}</span></div>
    <div class="panel-body" style="padding:16px 20px;">${conflictos.map(googleCalendarioSugerenciaCardHTML).join("")}</div>
  </div>` : ''}
  ${sinMatch.length ? `
  <div class="panel">
    <div class="panel-head"><h3>🤔 Eventos de Google Calendar sin identificar</h3><span class="count">${sinMatch.length}</span></div>
    <div class="panel-body" style="padding:16px 20px;">${sinMatch.map(googleCalendarioSugerenciaCardHTML).join("")}</div>
  </div>` : ''}`;
  })()}
  ${pendientes.length ? `
  <div class="panel">
    <div class="panel-head"><h3>Pendientes</h3><span class="count">${pendientes.length}</span></div>
    <div class="panel-body" style="padding:16px 20px;">${pendientes.map(supervisorPreguntaCardHTML).join("")}</div>
  </div>` : `<div class="panel"><div class="panel-body"><div class="empty">Sin preguntas pendientes por ahora.</div></div></div>`}
  ${historial.length ? `
  <div class="panel">
    <div class="panel-head"><h3>Historial</h3><span class="count">${historial.length}</span></div>
    <div class="panel-body" style="padding:0;">${historial.map(p=>`
      <div style="padding:12px 20px; border-bottom:1px solid var(--border);">
        <div class="aviso-caso">${escapeHTML(p.expediente_actor)} <span style="color:var(--gray); font-weight:400;">vs</span> ${escapeHTML(truncate(p.expediente_demandado||'—',30))} ${p.expediente_exp? `&middot; Exp. ${escapeHTML(p.expediente_exp)}`:''}</div>
        <div class="aviso-fuente">Sobre: ${escapeHTML(etapaLabelPorKey(p.etapa_key))}</div>
        <div class="aviso-resumen" style="margin-top:6px;">❓ ${escapeHTML(p.pregunta)}</div>
        <div class="aviso-resumen">💬 ${escapeHTML(p.respuesta||'—')}</div>
        <div class="aviso-meta">${p.estado==='aplicada'?`<span class="badge ok">✓ etapa actualizada sola${p.fecha_aplicada?': '+fmtDate(p.fecha_aplicada):''}</span>`:'Registrada, sin datos para actualizar nada solo'}${p.respondido_por_nombre?' &middot; Contestó '+escapeHTML(p.respondido_por_nombre):''}${p.respondido_en?' el '+new Date(p.respondido_en).toLocaleDateString('es-MX'):''}</div>
      </div>`).join("")}</div>
  </div>` : ''}`;
}

function agendaHTML(){
  const isAdmin = CURRENT_USER.role === 'Administrador';
  let all = marcarChoquesDeAgenda(buildAgendaEntries());
  const today = new Date(); today.setHours(0,0,0,0);
  const todayISO = dateToISO(today);

  // Resumen por socio (solo Administrador) — cuenta pendientes/vencidos de
  // cada socio sin filtrar todavía, para poder elegir a quién ver de un
  // vistazo. Un asunto con dos socios asignados cuenta en el renglón de
  // cada uno (los dos deben verlo en su propia agenda), pero el total de
  // "Todos" se calcula aparte sobre la lista completa para no contarlo dos
  // veces ahí.
  const resumenPorSocio = {};
  const resumenIAporSocio = {};
  const totalesSinDuplicar = {vencidas:0, proximas:0};
  const totalesIASinDuplicar = {alta:0, media:0, baja:0};
  if(isAdmin){
    all.forEach(e=>{
      if(e.fecha < todayISO) totalesSinDuplicar.vencidas++; else totalesSinDuplicar.proximas++;
      if(e.tipo==='accion_ia') totalesIASinDuplicar[e.k.urgencia_ia]++;
      const nombres = assignedLawyers(e.k);
      (nombres.length ? nombres : ['Sin asignar']).forEach(n=>{
        if(!resumenPorSocio[n]) resumenPorSocio[n] = {vencidas:0, proximas:0};
        if(e.fecha < todayISO) resumenPorSocio[n].vencidas++; else resumenPorSocio[n].proximas++;
        if(e.tipo==='accion_ia'){
          if(!resumenIAporSocio[n]) resumenIAporSocio[n] = {alta:0, media:0, baja:0};
          resumenIAporSocio[n][e.k.urgencia_ia]++;
        }
      });
    });
  }

  if(isAdmin && AGENDA_SOCIO !== 'todos'){
    all = all.filter(e=> (assignedLawyers(e.k).length ? assignedLawyers(e.k) : ['Sin asignar']).includes(AGENDA_SOCIO));
  }
  const vencidas = all.filter(e=>e.fecha < todayISO);
  const proximas = all.filter(e=>e.fecha >= todayISO);
  const accionesIA = all.filter(e=>e.tipo==='accion_ia');

  const row = agendaRowHTML;

  const tabsHTML = `
  <div style="display:flex; gap:8px; margin-bottom:16px; flex-wrap:wrap;">
    <button class="btn ${AGENDA_TAB==='general'?'':'secondary'}" data-agenda-tab="general" style="padding:8px 16px;">General</button>
    <button class="btn ${AGENDA_TAB==='calendario'?'':'secondary'}" data-agenda-tab="calendario" style="padding:8px 16px;">Calendario</button>
    <button class="btn ${AGENDA_TAB==='asesorias'?'':'secondary'}" data-agenda-tab="asesorias" style="padding:8px 16px;">Asesorías</button>
    <button class="btn ${AGENDA_TAB==='ia'?'':'secondary'}" data-agenda-tab="ia" style="padding:8px 16px;">Seguimiento IA</button>
  </div>`;

  if(AGENDA_TAB === 'calendario'){
    return tabsHTML + `
    ${isAdmin ? `
    <div class="panel" style="margin-bottom:16px;">
      <div class="panel-head"><h3>Pendientes por socio</h3><span class="count">${Object.keys(resumenPorSocio).length}</span></div>
      <div class="panel-body" style="padding:0;">
        <table><thead><tr><th>Socio</th><th>Vencidas</th><th>Próximas</th><th></th></tr></thead><tbody>
          <tr data-agenda-socio="todos" style="cursor:pointer; ${AGENDA_SOCIO==='todos'?'background:var(--parchment);':''}">
            <td><strong>Todos</strong></td>
            <td>${totalesSinDuplicar.vencidas}</td>
            <td>${totalesSinDuplicar.proximas}</td>
            <td></td>
          </tr>
          ${Object.keys(resumenPorSocio).sort((a,b)=>resumenPorSocio[b].vencidas-resumenPorSocio[a].vencidas).map(n=>`
          <tr data-agenda-socio="${escapeHTML(n)}" style="cursor:pointer; ${AGENDA_SOCIO===n?'background:var(--parchment);':''}">
            <td>${escapeHTML(n)}</td>
            <td style="color:${resumenPorSocio[n].vencidas>0?'var(--red)':'inherit'}; font-weight:${resumenPorSocio[n].vencidas>0?'700':'400'};">${resumenPorSocio[n].vencidas}</td>
            <td>${resumenPorSocio[n].proximas}</td>
            <td><button class="btn secondary" data-agenda-socio="${escapeHTML(n)}" style="padding:5px 10px; font-size:11px;">Ver</button></td>
          </tr>`).join("")}
        </tbody></table>
      </div>
    </div>` : ""}
    ${isAdmin && AGENDA_SOCIO!=='todos' ? `<div class="notice" style="max-width:100%; margin-bottom:16px;">Mostrando solo lo de <strong>${escapeHTML(AGENDA_SOCIO)}</strong>. <button class="btn secondary" data-agenda-socio="todos" style="padding:4px 10px; font-size:11px; margin-left:6px;">Ver todos</button></div>` : ""}
    <div class="panel">
      <div class="panel-body" style="padding:16px 20px;">
        ${calendarioHTML(all)}
      </div>
    </div>
    <div class="notice" style="margin-top:12px; max-width:100%;">Clic en cualquier pendiente del calendario abre el expediente directo. &#9888; marca choque de horario con otro socio en la misma fecha y hora. ⏰ marca un aviso de "vence mañana" (prescripción/amparo) -- el vencimiento real sigue marcado también el día exacto.</div>
    `;
  }

  if(AGENDA_TAB === 'asesorias'){
    return tabsHTML + citasPanelHTML(true) + disponibilidadPanelHTML();
  }

  if(AGENDA_TAB === 'ia'){
    const vencidasIA = accionesIA.filter(e=>e.fecha < todayISO);
    const proximasIA = accionesIA.filter(e=>e.fecha >= todayISO);
    return tabsHTML + `
    <div class="notice" style="margin-bottom:16px; max-width:100%;">Próxima acción sugerida por el informe ejecutivo con IA de cada expediente. La IA solo clasifica qué tan urgente es (alta/media/baja) a partir de lo que ya sabe del caso — la fecha de seguimiento la calcula el sistema con días hábiles normales, nunca es un plazo legal inventado por la IA.</div>
    <div style="margin-bottom:16px;">
      <button class="btn" id="actualizarTodosInformesBtn" ${SEGUIMIENTO_IA_BULK?'disabled':''}>${SEGUIMIENTO_IA_BULK ? `Actualizando ${SEGUIMIENTO_IA_BULK.actual} de ${SEGUIMIENTO_IA_BULK.total}...` : 'Actualizar informes de todos los expedientes activos'}</button>
      ${!SEGUIMIENTO_IA_BULK ? `<span style="font-size:11.5px; color:var(--gray); margin-left:10px;">Hace falta una vez para que los expedientes que ya tenían informe generado antes traigan también la próxima acción.</span>` : ''}
    </div>
    ${isAdmin ? `
    <div class="panel">
      <div class="panel-head"><h3>Seguimiento por socio</h3><span class="count">${Object.keys(resumenIAporSocio).length}</span></div>
      <div class="panel-body" style="padding:0;">
        <table><thead><tr><th>Socio</th><th>Urgente</th><th>Media</th><th>Sin prisa</th><th></th></tr></thead><tbody>
          <tr data-agenda-socio="todos" style="cursor:pointer; ${AGENDA_SOCIO==='todos'?'background:var(--parchment);':''}">
            <td><strong>Todos</strong></td>
            <td style="color:var(--red); font-weight:700;">${totalesIASinDuplicar.alta}</td>
            <td>${totalesIASinDuplicar.media}</td>
            <td>${totalesIASinDuplicar.baja}</td>
            <td></td>
          </tr>
          ${Object.keys(resumenIAporSocio).sort((a,b)=>resumenIAporSocio[b].alta-resumenIAporSocio[a].alta).map(n=>`
          <tr data-agenda-socio="${escapeHTML(n)}" style="cursor:pointer; ${AGENDA_SOCIO===n?'background:var(--parchment);':''}">
            <td>${escapeHTML(n)}</td>
            <td style="color:${resumenIAporSocio[n].alta>0?'var(--red)':'inherit'}; font-weight:${resumenIAporSocio[n].alta>0?'700':'400'};">${resumenIAporSocio[n].alta}</td>
            <td>${resumenIAporSocio[n].media}</td>
            <td>${resumenIAporSocio[n].baja}</td>
            <td><button class="btn secondary" data-agenda-socio="${escapeHTML(n)}" style="padding:5px 10px; font-size:11px;">Ver</button></td>
          </tr>`).join("")}
        </tbody></table>
      </div>
    </div>` : ""}
    ${isAdmin && AGENDA_SOCIO!=='todos' ? `<div class="notice" style="max-width:100%;">Mostrando solo lo de <strong>${escapeHTML(AGENDA_SOCIO)}</strong>. <button class="btn secondary" data-agenda-socio="todos" style="padding:4px 10px; font-size:11px; margin-left:6px;">Ver todos</button></div>` : ""}
    ${vencidasIA.length? `
    <div class="panel">
      <div class="panel-head"><h3>&#9888; Vencidas / requieren atención inmediata</h3><span class="count">${vencidasIA.length}</span></div>
      <div class="panel-body">${vencidasIA.map(row).join("")}</div>
    </div>` : ""}
    <div class="panel">
      <div class="panel-head"><h3>Seguimiento próximo</h3><span class="count">${proximasIA.length}</span></div>
      <div class="panel-body">${proximasIA.length? proximasIA.map(row).join("") : '<div class="empty">Sin acciones sugeridas por ahora. Se llenan solas conforme se genera o actualiza el informe ejecutivo de cada expediente.</div>'}</div>
    </div>
    `;
  }

  return tabsHTML + `
  <div class="panel">
    <div class="panel-head"><h3>Google Calendar</h3></div>
    <div class="panel-body" style="padding:16px 20px;">
      ${GOOGLE_STATUS.conectado ? `
        <div style="font-size:13px; color:var(--ink); margin-bottom:10px;">Conectado como <strong>${escapeHTML(GOOGLE_STATUS.email||'')}</strong>. Audiencias, pagos, prescripción y amparo se envían a tu calendario de Google — los cambios solo van del sistema hacia Google, no al revés.</div>
        <button class="btn" id="googleSyncBtn">Sincronizar ahora</button>
        <button class="btn secondary" id="googleDisconnectBtn" style="margin-left:8px;">Desconectar</button>
        <span id="googleSyncStatus" style="margin-left:10px; font-size:12px; color:var(--gray);"></span>
      ` : `
        <div class="notice" style="margin-bottom:12px;">Conecta tu cuenta de Google para que tus audiencias, pagos, vencimientos de prescripción y de amparo aparezcan solos en tu Google Calendar (recordatorios incluidos). Es de un solo sentido: lo que edites directo en Google Calendar no se refleja aquí.</div>
        <button class="btn" id="googleConnectBtn">Conectar con Google Calendar</button>
      `}
    </div>
  </div>
  ${isAdmin ? `
  <div class="panel">
    <div class="panel-head"><h3>Pendientes por socio</h3><span class="count">${Object.keys(resumenPorSocio).length}</span></div>
    <div class="panel-body" style="padding:0;">
      <table><thead><tr><th>Socio</th><th>Vencidas</th><th>Próximas</th><th></th></tr></thead><tbody>
        <tr data-agenda-socio="todos" style="cursor:pointer; ${AGENDA_SOCIO==='todos'?'background:var(--parchment);':''}">
          <td><strong>Todos</strong></td>
          <td>${totalesSinDuplicar.vencidas}</td>
          <td>${totalesSinDuplicar.proximas}</td>
          <td></td>
        </tr>
        ${Object.keys(resumenPorSocio).sort((a,b)=>resumenPorSocio[b].vencidas-resumenPorSocio[a].vencidas).map(n=>`
        <tr data-agenda-socio="${escapeHTML(n)}" style="cursor:pointer; ${AGENDA_SOCIO===n?'background:var(--parchment);':''}">
          <td>${escapeHTML(n)}</td>
          <td style="color:${resumenPorSocio[n].vencidas>0?'var(--red)':'inherit'}; font-weight:${resumenPorSocio[n].vencidas>0?'700':'400'};">${resumenPorSocio[n].vencidas}</td>
          <td>${resumenPorSocio[n].proximas}</td>
          <td><button class="btn secondary" data-agenda-socio="${escapeHTML(n)}" style="padding:5px 10px; font-size:11px;">Ver</button></td>
        </tr>`).join("")}
      </tbody></table>
    </div>
  </div>` : ""}
  ${isAdmin && AGENDA_SOCIO!=='todos' ? `<div class="notice" style="max-width:100%;">Mostrando solo lo de <strong>${escapeHTML(AGENDA_SOCIO)}</strong>. <button class="btn secondary" data-agenda-socio="todos" style="padding:4px 10px; font-size:11px; margin-left:6px;">Ver todos</button></div>` : ""}
  ${avisosNuevosCount()>0? `
  <div class="panel">
    <div class="panel-head"><h3>&#128276; Avisos de boletines por revisar</h3><span class="count">${avisosNuevosCount()}</span></div>
    <div class="panel-body" style="padding:16px 20px;">${AVISOS_BOLETIN.filter(a=>a.estado==='nuevo').map(a=>`
      <div class="aviso-card" data-aviso-id="${a.id}">
        <div class="aviso-head">
          <div data-id="${a.expediente_id}" data-tab="boletin" style="cursor:pointer;">
            <div class="aviso-caso">${escapeHTML(a.expediente_actor)} <span style="color:var(--gray); font-weight:400;">vs</span> ${escapeHTML(truncate(a.expediente_demandado||'—',30))} ${a.expediente_exp? `&middot; Exp. ${escapeHTML(a.expediente_exp)}`:''}</div>
            <div class="aviso-fuente">${escapeHTML(FUENTE_BOLETIN_LABEL[a.fuente]||a.fuente)} ${a.origen==='manual'?'&middot; revisión registrada a mano':'&middot; encontrado automáticamente'}</div>
          </div>
          <span class="badge warn" style="flex-shrink:0;">nuevo</span>
        </div>
        <div class="aviso-resumen">${escapeHTML(a.resumen)}</div>
        ${avisoIaHTML(a)}
        <div class="aviso-meta">${a.fecha_publicacion? 'Fecha del boletín: '+fmtDate(a.fecha_publicacion)+' &middot; ':''}${a.origen==='manual'?'Registrado por '+escapeHTML(a.creado_por_nombre||'—')+' el ':'Encontrado el '}${new Date(a.creado_en).toLocaleDateString('es-MX')}${a.url_verificacion? ` &middot; <a href="${escapeHTML(a.url_verificacion)}" target="_blank" rel="noopener">ver fuente</a>`:''}</div>
        <div class="aviso-actions">
          <button class="btn secondary" data-aviso-mark="${a.id}" data-estado="revisado" style="padding:6px 12px; font-size:11.5px;">Marcar revisado</button>
          <button class="btn secondary" data-aviso-mark="${a.id}" data-estado="descartado" style="padding:6px 12px; font-size:11.5px;">Descartar</button>
          ${a.documento_id? `<button class="btn secondary" data-aviso-borrar-doc="${a.id}" data-documento-id="${a.documento_id}" style="padding:6px 12px; font-size:11.5px; color:var(--red);">Borrar documento</button>`:''}
        </div>
      </div>`).join("")}</div>
  </div>` : ""}
  ${vencidas.length? `
  <div class="panel">
    <div class="panel-head"><h3>&#9888; Vencidas / requieren atención inmediata</h3><span class="count">${vencidas.length}</span></div>
    <div class="panel-body">${vencidas.map(row).join("")}</div>
  </div>` : ""}
  <div class="panel">
    <div class="panel-head"><h3>Próximos eventos</h3><span class="count">${proximas.length}</span></div>
    <div class="panel-body">${proximas.length? proximas.map(row).join("") : '<div class="empty">Sin eventos programados. Agrega pagos, amparos, pendientes o marca etapas desde la ficha de cada asunto.</div>'}</div>
  </div>
  <div class="notice" style="max-width:100%;">Esta agenda combina: pagos de convenios pendientes de cobro, vencimientos del plazo de prescripción (Título Décimo LFT, según el tipo de cada asunto), términos de amparo directo (Art. 17 Ley de Amparo, 15 días hábiles), pendientes que registres manualmente (objeciones, audiencias, desahogos) y avisos de posible atraso frente a los plazos del procedimiento ordinario laboral (Arts. 873 y 873-A LFT). Usa el botón de cada fila para marcarlo cumplido y que deje de aparecer como pendiente. Verifica siempre el calendario oficial de días inhábiles del Tribunal correspondiente.</div>
  `;
}

function formatoDemandaHTML(){
  const esOriginal = PLANTILLA_DOCX_B64 === PLANTILLA_DOCX_DEFAULT_B64;
  return `
  <div class="notice" style="margin-bottom:18px;">La demanda se genera a partir de un archivo <strong>.docx real</strong> de Word (no un texto plano): se conserva el formato, el membrete y las fuentes del despacho. Para cambiarla, sigue estos 2 pasos:</div>

  <div style="display:flex; gap:16px; flex-wrap:wrap; margin-bottom:18px;">
    <div style="flex:1; min-width:240px; border:1px solid var(--border); border-radius:10px; padding:18px; background:var(--paper);">
      <div style="font-family:var(--serif); font-weight:700; font-size:15px; color:var(--ink); margin-bottom:8px;">1. Modificar</div>
      <div style="font-size:12.5px; color:var(--gray); margin-bottom:12px;">Descarga el archivo de Word actual y edítalo con Word normalmente: agrega, quita o cambia lo que necesites. No borres los campos entre llaves dobles (<code>{{actor}}</code>, etc.) que quieras que se sigan llenando solos.</div>
      <button class="btn" id="descargarPlantillaBtn" style="width:100%;">Modificar (descargar .docx)</button>
    </div>
    <div style="flex:1; min-width:240px; border:1px solid var(--border); border-radius:10px; padding:18px; background:var(--paper);">
      <div style="font-family:var(--serif); font-weight:700; font-size:15px; color:var(--ink); margin-bottom:8px;">2. Guardar</div>
      <div style="font-size:12.5px; color:var(--gray); margin-bottom:12px;">Cuando termines de editarlo y lo hayas guardado en tu computadora, súbelo aquí para que el sistema lo use de inmediato en todas las demandas nuevas.</div>
      <label class="btn" style="width:100%; cursor:pointer; display:block; text-align:center;">Guardar (subir .docx editado)
        <input type="file" id="subirPlantillaInput" accept=".docx" style="display:none;">
      </label>
    </div>
  </div>

  <div class="legal-box" style="margin-bottom:16px;">
    <strong>Campos disponibles para usar en el Word:</strong> <code>{{actor}}, {{demandado}}, {{giro_empresa}}, {{dom_demandado}}, {{dom_testigos}}, {{puesto}}, {{puesto_despidio}}, {{fecha_ingreso_letra}}, {{fecha_baja_letra}}, {{salario_mensual_num}}, {{salario_diario_num}}, {{salario_mensual_letra}}, {{curp}}, {{instancia}}, {{quien_despidio}}, {{hora_despido}}, {{testigos}}, {{fecha_hoy_letra}}, {{ciudad_firma}}, {{hora_entrada}}, {{hora_salida}}, {{hora_salida_normal}}, {{hora_inicio_extra}}, {{texto_comida}}, {{dias_laborados}}, {{tipo_jornada_texto}}, {{horas_extra_diarias}}, {{horas_extra_semanales}}, {{rescision_fraccion}}, {{rescision_motivo_breve}}, {{fecha_rescision_letra}}, {{fecha_desde_incumplimiento_letra}}, {{persona_responsable_incumplimiento}}, {{hecho_causa_auto}}, {{hecho_causa_narrativa}}, {{pruebas_adicionales}}, {{prestaciones_opcionales}} (solo en la plantilla "Rescisión Art. 51"), {{monto_prima_antiguedad_num}}, {{monto_prima_antiguedad_letra}}, {{fecha_solicitud_interna_letra}}, {{hora_solicitud_interna}}, {{folio_solicitud_interna}}, {{funcionario_rh_nombre}}, {{funcionario_rh_puesto}}, {{numero_oficio_respuesta}}, {{fecha_oficio_respuesta_letra}}, {{director_firma_nombre}}, {{coordinador_archivo_nombre}}, {{gerente_gestion_nombre}}, {{folio_fiscal_cfdi}}, {{periodo_recibo_desde_letra}}, {{periodo_recibo_hasta_letra}}, {{salario_quincenal_num}}, {{rfc_emisor_demandado}}, {{fecha_hoja_servicios_letra}}, {{numero_documento_fump}}, {{fecha_documento_fump_letra}}, {{periodo_recibo_desde_iso}}, {{periodo_recibo_hasta_iso}}, {{periodo_vacaciones_anterior}} (solo Rescisión Art. 51), {{periodo_vacaciones_actual}} (solo Rescisión Art. 51)</code>
  </div>
  <div id="plantillaStatus" style="font-size:12px; color:var(--gray);">${esOriginal ? 'Estado actual: usando la plantilla original del despacho.' : 'Estado actual: usando una plantilla personalizada, subida por el Administrador.'}</div>
  ${!esOriginal ? `<button class="btn secondary" id="resetPlantillaBtn" style="margin-top:10px;">Restaurar plantilla original del despacho</button>` : ''}

  <div class="divider"></div>
  <div style="font-family:var(--serif); font-size:17px; font-weight:700; color:var(--ink); margin-bottom:8px;">Otras plantillas de escritos</div>
  <div class="notice" style="margin-bottom:16px;">Además de la demanda, puedes subir tantas plantillas .docx como necesites (contestación, promoción, oficio, lo que uses seguido). Funcionan igual: mismos campos entre llaves dobles, se autocompletan con los datos del expediente. Cada una aparece como opción al generar un escrito desde la ficha de cualquier asunto.</div>
  <div class="grid2" style="margin-bottom:6px;">
    <div class="field"><label>Nombre de la plantilla</label><input type="text" id="nuevaPlantillaNombre" placeholder="Ej. Contestación de demanda"></div>
    <div class="field"><label>Descripción (opcional)</label><input type="text" id="nuevaPlantillaDescripcion" placeholder="Para qué se usa"></div>
  </div>
  <label class="btn secondary" style="cursor:pointer; display:inline-block;">Elegir archivo .docx
    <input type="file" id="nuevaPlantillaInput" accept=".docx" style="display:none;">
  </label>
  <span id="nuevaPlantillaNombreArchivo" style="font-size:12px; color:var(--gray); margin-left:8px;"></span>
  <div style="margin-top:10px;"><button class="btn" id="agregarPlantillaBtn">Agregar plantilla</button> <span id="nuevaPlantillaStatus" style="font-size:12px; color:var(--gray); margin-left:8px;"></span></div>

  <div class="panel" style="margin-top:16px;">
    <div class="panel-head"><h3>Plantillas subidas</h3><span class="count">${PLANTILLAS_LIB.length}</span></div>
    <div class="panel-body" style="padding:0;">
      <table><thead><tr><th>Nombre</th><th>Descripción</th><th>Subida por</th><th>Fecha</th><th></th></tr></thead><tbody>
        ${PLANTILLAS_LIB.map(p=>`
          <tr>
            <td>${escapeHTML(p.nombre)}</td>
            <td>${escapeHTML(p.descripcion||'—')}</td>
            <td>${escapeHTML(p.creado_por_nombre||'—')}</td>
            <td style="font-size:11.5px;">${new Date(p.creado_en).toLocaleDateString('es-MX')}</td>
            <td style="white-space:nowrap;">
              <button class="btn secondary" data-descargar-plantilla="${p.id}" data-nombre-plantilla="${escapeHTML(p.nombre)}" style="padding:5px 10px; font-size:11px;">Descargar</button>
              <button class="btn secondary" data-delete-plantilla="${p.id}" style="padding:5px 10px; font-size:11px;">Eliminar</button>
            </td>
          </tr>`).join("") || `<tr><td colspan="5" class="empty">Sin plantillas adicionales todavía.</td></tr>`}
      </tbody></table>
    </div>
  </div>
  `;
}



// ---------------------------------------------------------------
// Respaldo completo del sistema: junta todo lo que vive en el almacenamiento
// (notas, etapas, convenios, casos nuevos, equipo, plantilla de demanda) en
// un solo archivo descargable, y permite restaurarlo después.
// ---------------------------------------------------------------
function exportarRespaldo(){
  window.open(API_BASE + 'backup_export.php', '_blank');
}

// ---------------------------------------------------------------
// Validación de Tribunal / número de expediente (13 nov 2026) -- pedido
// explícito del usuario tras el caso de Isabel Torres Arizmendi (Exp.
// 2235/2026, que resultó compartir número con otro caso de otro tribunal
// -- ver CLAUDE.md): "sería bueno que revisara que esté correcto el
// número de tribunal, la entidad y el número de expediente" para atrapar
// errores de captura ANTES de que un robot simplemente no encuentre nada
// (o, peor, encuentre el caso EQUIVOCADO por coincidencia de número).
// Todo corre en el navegador con datos que ya están cargados (CASES_DATA,
// los catálogos de Tribunal) -- no hace falta ningún endpoint nuevo, y
// nunca corrige nada solo, solo señala para que el abogado lo revise.
function validarTribunalesExpedientes(){
  const activos = CASES_DATA.filter(k => !estaConcluido(k) && (k.tribunal || k.junta));
  const resultados = [];
  const porParTribunalExp = {};
  activos.forEach(k => {
    const tribunal = (k.tribunal || k.junta || '').trim();
    const exp = (k.exp || '').trim();
    if (!tribunal) return;
    const motivos = [];
    if (exp && !/^\d+\/\d{4}$/.test(exp)) {
      motivos.push(`El número de expediente ("${exp}") no sigue el formato esperado NNN/AAAA -- revisa si hay un error de captura.`);
    }
    if (!findTribunalEstado(tribunal)) {
      motivos.push(`El Tribunal capturado ("${tribunal}") no coincide con ninguno del catálogo del selector -- probablemente se escribió a mano en vez de elegirlo de la lista, revisa que esté bien escrito.`);
    }
    if (exp) {
      const key = tribunal.toLowerCase() + '|' + exp.toLowerCase();
      (porParTribunalExp[key] = porParTribunalExp[key] || []).push(k);
    }
    if (motivos.length) resultados.push({ kase: k, motivos });
  });
  // El número de expediente solo es único DENTRO de cada tribunal, no en
  // todo el país -- si 2 expedientes DISTINTOS comparten tribunal+número,
  // casi seguro uno de los 2 tiene un error de captura (mismo patrón real
  // que confundió a la auditoría integral con avisos de otro caso).
  Object.values(porParTribunalExp).forEach(grupo => {
    if (grupo.length <= 1) return;
    grupo.forEach(k => {
      const otros = grupo.filter(x => x.id !== k.id).map(x => `${x.actor||'—'} vs ${x.demandado||'—'}`).join('; ');
      const motivo = `Comparte Tribunal + número de expediente con otro(s) expediente(s) del sistema (${otros}) -- el número de expediente solo es único dentro de cada tribunal, así que probablemente uno de los 2 tiene un error de captura.`;
      let r = resultados.find(r => r.kase.id === k.id);
      if (r) r.motivos.push(motivo); else resultados.push({ kase: k, motivos: [motivo] });
    });
  });
  return resultados;
}

function tribunalValidacionHTML(){
  const resultados = validarTribunalesExpedientes();
  return `
  <div class="panel"><div class="panel-body" style="padding:18px 24px;">
    <div style="font-family:var(--serif); font-weight:700; font-size:15px; color:var(--ink); margin-bottom:8px;">Validación de Tribunal / número de expediente</div>
    <div class="notice" style="margin-bottom:14px;">De los expedientes activos con Tribunal capturado, señala los que tienen algo que podría hacer que los robots de monitoreo nunca los encuentren (o encuentren el caso equivocado): el número de expediente no sigue el formato esperado, el Tribunal no coincide con el catálogo del selector, o comparte Tribunal + número con otro expediente distinto. Nunca corrige nada solo.</div>
    ${resultados.length ? `
    <table><thead><tr><th>Expediente</th><th>Tribunal capturado</th><th>Exp.</th><th>Posible problema</th></tr></thead><tbody>
      ${resultados.map(r=>`<tr>
        <td data-id="${r.kase.id}" style="cursor:pointer; font-size:12.5px;">${escapeHTML(r.kase.actor||'—')} <span style="color:var(--gray);">vs</span> ${escapeHTML(truncate(r.kase.demandado||'—',24))}</td>
        <td style="font-size:12px;">${escapeHTML(r.kase.tribunal || r.kase.junta || '—')}</td>
        <td style="font-size:12px; white-space:nowrap;">${escapeHTML(r.kase.exp||'—')}</td>
        <td style="font-size:12px;">${r.motivos.map(m=>`<div style="margin-bottom:4px;">⚠️ ${escapeHTML(m)}</div>`).join('')}</td>
      </tr>`).join("")}
    </tbody></table>` : '<div class="empty">Sin expedientes sospechosos -- todos los Tribunales capturados coinciden con el catálogo y no hay números repetidos entre tribunales.</div>'}
  </div></div>`;
}

function equipoHTML(){
  const rows = USUARIOS_ADMIN.map(u=>{
    return `<tr data-rename="${u.id}"><td><strong>${escapeHTML(u.nombre)}</strong>${u.activo? '' : ' <span class="badge closed">inactivo</span>'}${u.debe_cambiar_password? ' <span class="badge warn">pendiente de 1er acceso</span>' : ''}</td><td>${escapeHTML(u.email)}</td><td>${mapRol(u.rol)}</td><td>${u.num_casos} asuntos</td>
      <td style="white-space:nowrap;">
        <button class="btn secondary" data-rename-btn="${u.id}" style="padding:5px 10px; font-size:11px;">Renombrar</button>
        <button class="btn secondary" data-resetpass-btn="${u.id}" style="padding:5px 10px; font-size:11px;">Restablecer contraseña</button>
        <button class="btn secondary" data-toggle-activo="${u.id}" data-activo="${u.activo?1:0}" style="padding:5px 10px; font-size:11px;">${u.activo? 'Desactivar' : 'Activar'}</button>
      </td></tr>`;
  }).join("");
  return `
  <div class="panel">
    <div class="panel-head"><h3>Socios del equipo</h3><span class="count">${USUARIOS_ADMIN.length}</span></div>
    <div class="panel-body" style="padding:0;">
      <table><thead><tr><th>Nombre</th><th>Correo</th><th>Rol</th><th>Carga de trabajo</th><th></th></tr></thead><tbody>${rows}</tbody></table>
    </div>
  </div>
  <div class="panel"><div class="panel-body" style="padding:18px 24px;">
    <button class="btn" id="addLawyerBtn2">+ Agregar socio</button>
    <div class="notice" style="margin-top:14px;">Cada asunto puede reasignarse a un socio del equipo desde su ficha (pestaña "Gestión interna"). Solo el usuario Administrador ve la totalidad de la cartera; cada socio asignado ve únicamente los asuntos que tiene a su cargo. Al crear un socio o restablecer su contraseña, el sistema genera una contraseña temporal — compártesela por un medio seguro (no por este sistema); se le pedirá cambiarla en su primer ingreso. "Desactivar" le quita el acceso de inmediato sin borrar su historial.</div>
  </div></div>
  <div class="panel"><div class="panel-body" style="padding:18px 24px;">
    <div style="font-family:var(--serif); font-weight:700; font-size:15px; color:var(--ink); margin-bottom:8px;">Parámetros del cálculo de liquidación</div>
    <div class="notice" style="margin-bottom:14px;">La prima de antigüedad (Art. 162 LFT) se topa a 2 veces el salario mínimo diario vigente. La CONASAMI publica un nuevo salario mínimo cada 1° de enero — actualízalo aquí cuando eso pase; el sistema recalcula todo solo, sin necesidad de tocar código.</div>
    <form id="salarioMinimoForm" style="display:flex; gap:10px; align-items:flex-end; flex-wrap:wrap;">
      <div class="field" style="margin:0;"><label>Salario mínimo diario (zona general)</label><input type="text" id="salarioMinimoInput" value="${SALARIO_MINIMO_DIARIO.toFixed(2)}" style="max-width:160px;"></div>
      <div class="field" style="margin:0;"><label>Zona libre de la frontera norte</label><input type="text" id="salarioMinimoFronteraInput" value="${SALARIO_MINIMO_FRONTERA.toFixed(2)}" style="max-width:160px;"></div>
      <button type="submit" class="btn">Guardar</button>
    </form>
  </div></div>
  <div class="panel"><div class="panel-body" style="padding:18px 24px;">
    <div style="font-family:var(--serif); font-weight:700; font-size:15px; color:var(--ink); margin-bottom:8px;">Jornada máxima legal (Art. 61 LFT)</div>
    <div class="notice" style="margin-bottom:14px;">Usada para calcular las horas extra en la demanda a partir del horario de entrada/salida capturado en cada asunto. Si la ley cambia (se prevé una reducción de jornada a partir de 2027), actualízala aquí — no hace falta tocar código ni la plantilla de Word.</div>
    <form id="jornadaMaximaForm" style="display:flex; gap:10px; align-items:flex-end; flex-wrap:wrap;">
      <div class="field" style="margin:0;"><label>Diurna (horas)</label><input type="text" id="jornadaDiurnaInput" value="${JORNADA_MAXIMA.diurna}" style="max-width:100px;"></div>
      <div class="field" style="margin:0;"><label>Nocturna (horas)</label><input type="text" id="jornadaNocturnaInput" value="${JORNADA_MAXIMA.nocturna}" style="max-width:100px;"></div>
      <div class="field" style="margin:0;"><label>Mixta (horas)</label><input type="text" id="jornadaMixtaInput" value="${JORNADA_MAXIMA.mixta}" style="max-width:100px;"></div>
      <button type="submit" class="btn">Guardar</button>
    </form>
  </div></div>
  <div class="panel"><div class="panel-body" style="padding:18px 24px;">
    <div style="font-family:var(--serif); font-weight:700; font-size:15px; color:var(--ink); margin-bottom:8px;">Calendarios de Google vigilados</div>
    <div class="notice" style="margin-bottom:14px;">Cada abogado agenda sus audiencias/citatorios directo en su propio sub-calendario de Google (ej. "Audiencias Lindsay") -- liga aquí cuál corresponde a cuál abogado para que el sistema los lea solo y sugiera a qué expediente corresponde cada evento (nunca lo aplica solo -- siempre pide confirmar con un tap en "Preguntas al abogado"). Usa la MISMA cuenta de Google que ya conectaste en "Mi cuenta" (tiene que ver todos esos sub-calendarios en su "Mis calendarios").</div>
    ${GOOGLE_CALENDARIOS_MAPEO.length ? `
    <table style="margin-bottom:14px;"><thead><tr><th>Calendario</th><th>Abogado</th><th></th></tr></thead><tbody>
      ${GOOGLE_CALENDARIOS_MAPEO.map(m=>`<tr>
        <td>${escapeHTML(m.nombre_calendario)}</td>
        <td>${escapeHTML(m.abogado_nombre)}</td>
        <td><button class="btn secondary" data-calendario-mapeo-quitar="${m.id}" style="padding:5px 10px; font-size:11px;">Quitar</button></td>
      </tr>`).join("")}
    </tbody></table>` : ''}
    <button class="btn secondary" id="cargarCalendariosGoogleBtn">${GOOGLE_CALENDARIOS_DISPONIBLES===null ? 'Cargar calendarios disponibles' : 'Actualizar lista'}</button>
    <div id="calendariosGoogleDisponiblesWrap" style="margin-top:12px;">
      ${GOOGLE_CALENDARIOS_DISPONIBLES && GOOGLE_CALENDARIOS_DISPONIBLES.length ? GOOGLE_CALENDARIOS_DISPONIBLES.map(c=>{
        const yaMapeado = GOOGLE_CALENDARIOS_MAPEO.find(m=>m.calendar_id===c.id);
        return `<div style="display:flex; align-items:center; gap:10px; padding:8px 0; border-bottom:1px solid var(--border); flex-wrap:wrap;">
          <div style="flex:1; min-width:180px; font-size:13px;">${escapeHTML(c.nombre)}</div>
          <select class="calendario-google-abogado-select" data-calendar-id="${escapeHTML(c.id)}" data-calendar-nombre="${escapeHTML(c.nombre)}" style="padding:6px 8px; border:1px solid var(--border); border-radius:6px; font-size:12.5px;">
            <option value="">— No vigilar —</option>
            ${EQUIPO.map(u=>`<option value="${u.id}" ${yaMapeado && yaMapeado.abogado_id===u.id?'selected':''}>${escapeHTML(u.name)}</option>`).join("")}
          </select>
          <button class="btn secondary" data-calendario-mapeo-guardar style="padding:5px 10px; font-size:11px;">Guardar</button>
        </div>`;
      }).join("") : (GOOGLE_CALENDARIOS_DISPONIBLES && !GOOGLE_CALENDARIOS_DISPONIBLES.length ? '<div class="empty">Sin calendarios encontrados en esa cuenta de Google.</div>' : '')}
    </div>
  </div></div>
  <div class="panel"><div class="panel-body" style="padding:18px 24px;">
    <div style="font-family:var(--serif); font-weight:700; font-size:15px; color:var(--ink); margin-bottom:8px;">Actividad de la IA (últimos 30 días)</div>
    <div class="notice" style="margin-bottom:14px;">Cada vez que la IA llena una etapa sola (acuerdos de boletín, documentos subidos, auditoría integral, Google Calendar) o rechaza una sugerencia por romper el orden cronológico, queda aquí -- para poder confirmar rápido que está haciendo lo correcto, sin tener que entrar expediente por expediente. Las acciones que un abogado confirmó con un tap (responder al supervisor, confirmar un evento de calendario) no cuentan aquí -- esas ya las revisó un humano antes de aplicarse.</div>
    ${IA_ACTIVIDAD.length ? `
    <table><thead><tr><th>Fecha</th><th>Expediente</th><th>Qué hizo</th></tr></thead><tbody>
      ${IA_ACTIVIDAD.map(a=>{
        const esRechazo = a.campo.includes('_rechazo_');
        const esRevisar = a.campo.startsWith('dato_ia_pregunta_') || a.campo.startsWith('dato_ia_diferencia_') || a.campo === 'dato_ia_tribunal_sin_catalogo';
        return `<tr>
          <td style="white-space:nowrap; font-size:12px;">${new Date(a.creado_en).toLocaleString('es-MX',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})}</td>
          <td data-id="${a.expediente_id}" style="cursor:pointer; font-size:12.5px;">${escapeHTML(a.expediente_actor||'—')} <span style="color:var(--gray);">vs</span> ${escapeHTML(truncate(a.expediente_demandado||'—',24))}</td>
          <td style="font-size:12.5px;">
            <span class="badge ${esRechazo?'crit':esRevisar?'warn':'ok'}" style="margin-right:6px;">${esRechazo?'✗ rechazado':esRevisar?'⚠ revisar':'✓ aplicado'}</span>
            ${escapeHTML(a.despues||'')}
          </td>
        </tr>`;
      }).join("")}
    </tbody></table>` : '<div class="empty">Sin actividad autónoma de la IA en los últimos 30 días.</div>'}
  </div></div>
  ${botRevisionesHTML()}
  <div class="panel"><div class="panel-body" style="padding:18px 24px;">
    <div style="font-family:var(--serif); font-weight:700; font-size:15px; color:var(--ink); margin-bottom:8px;">Credenciales de portales por abogado</div>
    <div class="notice" style="margin-bottom:14px;">Cada robot necesita la cuenta REAL del abogado en ese portal para poder entrar -- si falta, ese robot no tiene con qué revisar NINGUNO de los expedientes de ese abogado, aunque el Tribunal/número estén perfectos en el sistema. Cada quien guarda la suya desde "Mi cuenta".</div>
    ${CREDENCIALES_PORTALES.length ? `
    <table><thead><tr><th>Abogado</th><th>Federal (PJF)</th><th>Buzón CDMX</th><th>Correo Edomex</th></tr></thead><tbody>
      ${CREDENCIALES_PORTALES.map(u=>{
        const celda = (tiene, fecha) => tiene
          ? `<span class="badge ok">✓ guardada</span>${fecha ? `<div style="font-size:10.5px; color:var(--gray); margin-top:2px;">${new Date(fecha).toLocaleDateString('es-MX',{day:'numeric',month:'short',year:'numeric'})}</div>` : ''}`
          : `<span class="badge crit">✗ falta</span>`;
        return `<tr>
          <td style="font-size:12.5px;">${escapeHTML(u.nombre)}</td>
          <td>${celda(u.pjf, u.pjf_actualizado_en)}</td>
          <td>${celda(u.cdmx_buzon, u.cdmx_buzon_actualizado_en)}</td>
          <td>${celda(u.edomex_correo, u.edomex_correo_actualizado_en)}</td>
        </tr>`;
      }).join("")}
    </tbody></table>` : '<div class="empty">Sin abogados activos.</div>'}
  </div></div>
  <div class="panel"><div class="panel-body" style="padding:18px 24px;">
    <div style="font-family:var(--serif); font-weight:700; font-size:15px; color:var(--ink); margin-bottom:8px;">Robots de monitoreo</div>
    <div class="notice" style="margin-bottom:14px;">Cada robot (Federal, CDMX, Buzón CDMX, Edomex, Jurisprudencia) corre solo en la computadora del despacho -- aquí se ve la última vez que cada uno avisó al sistema que terminó. Si alguno lleva más tiempo del esperado sin avisar, también se manda un push diario al Administrador (sin tener que revisar esto a mano).</div>
    ${ROBOTS_HEARTBEATS.length ? `
    <table><thead><tr><th>Robot</th><th>Última corrida</th><th>Resultado</th></tr></thead><tbody>
      ${ROBOTS_HEARTBEATS.map(r=>{
        const fecha = r.ultima_corrida_en ? new Date(r.ultima_corrida_en.replace(' ','T')).toLocaleString('es-MX',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}) : 'nunca ha reportado';
        const estadoBadge = r.vencido
          ? `<span class="badge crit">✗ atrasado</span>`
          : (r.ultimo_ok === false ? `<span class="badge warn">⚠ corrió con error</span>` : `<span class="badge ok">✓ al día</span>`);
        return `<tr>
          <td style="font-size:12.5px;">${escapeHTML(r.nombre)}</td>
          <td style="font-size:12px; white-space:nowrap;">${fecha}</td>
          <td style="font-size:12.5px;">${estadoBadge}${r.ultimo_resumen ? `<div style="font-size:11px; color:var(--gray); margin-top:2px;">${escapeHTML(r.ultimo_resumen)}</div>` : ''}</td>
        </tr>`;
      }).join("")}
    </tbody></table>` : '<div class="empty">Sin datos todavía -- se llenan solos en la próxima corrida de cada robot.</div>'}
  </div></div>
  ${tribunalValidacionHTML()}
  <div class="panel"><div class="panel-body" style="padding:18px 24px;">
    <div style="font-family:var(--serif); font-weight:700; font-size:15px; color:var(--ink); margin-bottom:8px;">Respaldo de toda la información</div>
    <div class="notice" style="margin-bottom:14px;">Toda la información (etapas, notas, convenios, pagos, historial) vive ahora en la base de datos MySQL de tu hosting — el respaldo más confiable es el de cPanel (phpMyAdmin &rarr; Exportar, o la herramienta de "Copias de seguridad" de cPanel). Este botón descarga además un respaldo en JSON como referencia rápida.</div>
    <button class="btn secondary" id="descargarRespaldoBtn">Descargar respaldo (.json)</button>
  </div></div>`;
}

function diasInhabilesHTML(){
  const rows = DIAS_INHABILES.map(d=>`
    <tr data-diainhabil-row="${d.id}">
      <td>${fmtDate(d.fecha)}</td>
      <td>${escapeHTML(d.descripcion)}</td>
      <td>${escapeHTML(AMBITO_INHABIL_LABEL[d.ambito] || d.ambito)}</td>
      <td><button class="btn secondary" data-delete-diainhabil="${d.id}" style="padding:5px 10px; font-size:11px;">Quitar</button></td>
    </tr>`).join("");
  return `
  <div class="notice" style="margin-bottom:18px;">Este calendario se suma a sábados y domingos en <strong>todos</strong> los cómputos automáticos de plazos del sistema (etapas del expediente, amparo, y la pestaña "Pendientes"). Ya viene precargado con los descansos obligatorios de ley (Art. 74 LFT) para 2026 y 2027. Los recesos propios de cada tribunal (Semana Santa, fin de año, "puentes" locales) <strong>no vienen incluidos</strong> porque varían por tribunal y año — agrégalos aquí en cuanto los confirmes con el calendario oficial de cada uno. Ante un vencimiento crítico, verifica siempre con el tribunal.<br><br><strong>Asesorías:</strong> ningún día de esta lista se puede agendar. Para cerrar la agenda un día en que los tribunales sí trabajan (ej. 24 o 31 de diciembre), usa el ámbito <strong>"Solo asesorías"</strong>: así no se mueven los plazos.</div>
  <div class="panel"><div class="panel-body" style="padding:18px 24px;">
    <div style="font-family:var(--serif); font-weight:700; font-size:15px; color:var(--ink); margin-bottom:10px;">Agregar día inhábil</div>
    <form id="addDiaInhabilForm" style="display:flex; gap:10px; flex-wrap:wrap; align-items:flex-end;">
      <div class="field" style="margin:0;"><label>Fecha</label><input type="date" id="diaInhabilFecha" required></div>
      <div class="field" style="margin:0; flex:1; min-width:220px;"><label>Descripción</label><input type="text" id="diaInhabilDescripcion" placeholder="Ej. Receso de Semana Santa, Tribunal Laboral CDMX" required></div>
      <div class="field" style="margin:0;"><label>Ámbito</label>
        <select id="diaInhabilAmbito" style="padding:9px 11px; border:1px solid var(--border); border-radius:8px; background:var(--parchment); font-size:13px;">
          <option value="todos">Todos los ámbitos</option>
          <option value="federal">Federal (Art. 74 LFT)</option>
          <option value="cdmx">Tribunales locales — CDMX</option>
          <option value="edomex">Tribunales locales — Estado de México</option>
          <option value="asesorias">Solo asesorías (no cuenta para plazos)</option>
        </select>
      </div>
      <button type="submit" class="btn">Agregar</button>
    </form>
  </div></div>
  <div class="panel">
    <div class="panel-head"><h3>Calendario de días inhábiles</h3><span class="count">${DIAS_INHABILES.length}</span></div>
    <div class="panel-body" style="padding:0;">
      <table><thead><tr><th>Fecha</th><th>Descripción</th><th>Ámbito</th><th></th></tr></thead>
      <tbody>${rows || '<tr><td colspan="4" class="empty">Sin días inhábiles registrados.</td></tr>'}</tbody></table>
    </div>
  </div>`;
}

function miCuentaHTML(){
  const c = PJF_CREDENCIALES;
  const configurado = c && c.configurado;
  return `
  <div class="notice" style="margin-bottom:18px;">El robot que revisa el boletín Federal todos los días necesita iniciar sesión en el Portal de Servicios en Línea del Poder Judicial de la Federación (serviciosenlinea.pjf.gob.mx) para ver los expedientes donde apareces como autorizado. Guarda aquí tu propio usuario y contraseña de ese portal (los mismos con los que tú entras) para que el robot también revise tus casos federales. Tu contraseña se guarda cifrada — nadie del despacho puede verla, ni siquiera un administrador.</div>
  <div class="panel"><div class="panel-body" style="padding:18px 24px;">
    <div style="font-family:var(--serif); font-weight:700; font-size:15px; color:var(--ink); margin-bottom:10px;">Cuenta del Portal Federal (PJF)</div>
    ${configurado ? `<div class="notice" style="margin-bottom:14px; background:var(--amber-bg,#fdf6e3);">Ya tienes guardado el usuario <strong>${escapeHTML(c.pjf_usuario)}</strong>${c.actualizado_en ? ' (actualizado el '+new Date(c.actualizado_en).toLocaleDateString('es-MX')+')' : ''}. Para cambiarlo, captura los datos de nuevo abajo.</div>` : ''}
    <form id="pjfCredencialesForm" class="grid2">
      <div class="field"><label>Usuario del Portal Federal</label><input type="text" id="pjfUsuarioInput" placeholder="Tu usuario de serviciosenlinea.pjf.gob.mx" value="${configurado ? escapeHTML(c.pjf_usuario) : ''}"></div>
      <div class="field"><label>Contraseña del Portal Federal</label><input type="password" id="pjfPasswordInput" placeholder="Tu contraseña (siempre hay que volver a escribirla para guardar)"></div>
    </form>
    <div style="margin-top:12px; display:flex; gap:10px;">
      <button class="btn" id="savePjfCredencialesBtn">Guardar</button>
      ${configurado ? `<button class="btn secondary" id="borrarPjfCredencialesBtn">Quitar cuenta guardada</button>` : ''}
    </div>
  </div></div>
  ${edomexCorreoCredencialesHTML()}
  ${cdmxBuzonCredencialesHTML()}`;
}

function edomexCorreoCredencialesHTML(){
  const c = EDOMEX_CORREO_CREDENCIALES;
  const configurado = c && c.configurado;
  return `
  <div class="notice" style="margin:18px 0;">El Poder Judicial del Estado de México (Tlalnepantla) notifica los acuerdos de tus juicios laborales por un correo institucional (mail.pjedomex.gob.mx) -- NO es un correo normal (no se puede configurar en Outlook/Gmail), solo se consulta entrando a esa página con usuario y contraseña. Guárdalos aquí para que el robot revise esa bandeja por ti y reporte los acuerdos solo. Tu contraseña se guarda cifrada — nadie del despacho puede verla, ni siquiera un administrador.</div>
  <div class="panel"><div class="panel-body" style="padding:18px 24px;">
    <div style="font-family:var(--serif); font-weight:700; font-size:15px; color:var(--ink); margin-bottom:10px;">Correo de notificaciones electrónicas (Edomex)</div>
    ${configurado ? `<div class="notice" style="margin-bottom:14px; background:var(--amber-bg,#fdf6e3);">Ya tienes guardado el usuario <strong>${escapeHTML(c.edomex_correo_usuario)}</strong>${c.actualizado_en ? ' (actualizado el '+new Date(c.actualizado_en).toLocaleDateString('es-MX')+')' : ''}. Para cambiarlo, captura los datos de nuevo abajo.</div>` : ''}
    <form id="edomexCorreoCredencialesForm" class="grid2">
      <div class="field"><label>Usuario del correo (ej. tu número de cuenta)</label><input type="text" id="edomexCorreoUsuarioInput" placeholder="Tu usuario de mail.pjedomex.gob.mx" value="${configurado ? escapeHTML(c.edomex_correo_usuario) : ''}"></div>
      <div class="field"><label>Contraseña del correo</label><input type="password" id="edomexCorreoPasswordInput" placeholder="Tu contraseña (siempre hay que volver a escribirla para guardar)"></div>
    </form>
    <div style="margin-top:12px; display:flex; gap:10px;">
      <button class="btn" id="saveEdomexCorreoCredencialesBtn">Guardar</button>
      ${configurado ? `<button class="btn secondary" id="borrarEdomexCorreoCredencialesBtn">Quitar cuenta guardada</button>` : ''}
    </div>
  </div></div>`;
}

function cdmxBuzonCredencialesHTML(){
  const c = CDMX_BUZON_CREDENCIALES;
  const configurado = c && c.configurado;
  return `
  <div class="notice" style="margin:18px 0;">El Poder Judicial de la Ciudad de México notifica los acuerdos de tus juicios laborales por el Buzón Electrónico Laboral (buzonelectronicolaboral.poderjudicialcdmx.gob.mx) -- se consulta entrando a esa página con tu correo y contraseña. Guárdalos aquí para que el robot revise tu buzón por ti y reporte los acuerdos solo. Tu contraseña se guarda cifrada — nadie del despacho puede verla, ni siquiera un administrador.</div>
  <div class="panel"><div class="panel-body" style="padding:18px 24px;">
    <div style="font-family:var(--serif); font-weight:700; font-size:15px; color:var(--ink); margin-bottom:10px;">Buzón Electrónico Laboral (CDMX)</div>
    ${configurado ? `<div class="notice" style="margin-bottom:14px; background:var(--amber-bg,#fdf6e3);">Ya tienes guardado el usuario <strong>${escapeHTML(c.cdmx_buzon_usuario)}</strong>${c.actualizado_en ? ' (actualizado el '+new Date(c.actualizado_en).toLocaleDateString('es-MX')+')' : ''}. Para cambiarlo, captura los datos de nuevo abajo.</div>` : ''}
    <form id="cdmxBuzonCredencialesForm" class="grid2">
      <div class="field"><label>Correo del Buzón</label><input type="text" id="cdmxBuzonUsuarioInput" placeholder="Tu correo de buzonelectronicolaboral.poderjudicialcdmx.gob.mx" value="${configurado ? escapeHTML(c.cdmx_buzon_usuario) : ''}"></div>
      <div class="field"><label>Contraseña del Buzón</label><input type="password" id="cdmxBuzonPasswordInput" placeholder="Tu contraseña (siempre hay que volver a escribirla para guardar)"></div>
    </form>
    <div style="margin-top:12px; display:flex; gap:10px;">
      <button class="btn" id="saveCdmxBuzonCredencialesBtn">Guardar</button>
      ${configurado ? `<button class="btn secondary" id="borrarCdmxBuzonCredencialesBtn">Quitar cuenta guardada</button>` : ''}
    </div>
  </div></div>`;
}

function clientePreviewHTML(){
  const list = visibleCases();
  return `
  <div class="notice" style="margin-bottom:18px;">Esta pantalla simula, dentro del propio sistema, lo que un cliente vería al consultar su asunto. Útil para decidir qué información compartir. Selecciona un expediente para previsualizarlo.</div>
  <div class="panel"><div class="panel-body" style="padding:0;">
    <table><thead><tr><th>Actor</th><th>Expediente</th><th>Estatus</th></tr></thead>
    <tbody>${list.map(k=>`<tr data-preview="${k.id}"><td>${escapeHTML(k.actor)}</td><td class="exp-code">${escapeHTML(k.exp||'—')}</td><td>${statusBadge(k)}</td></tr>`).join("")}</tbody></table>
  </div></div>`;
}

// ---------------------------------------------------------------
// Bindings de la vista activa (tabla, filas, chips)
// ---------------------------------------------------------------
function bindViewBody(){
  bindNegocioEmbudo();
  document.querySelectorAll('[data-acuerdo-abrir]').forEach(el=>{
    el.addEventListener('click', ()=>{
      const k = findCase(parseInt(el.dataset.acuerdoAbrir));
      if(k) openModal(k, 'documentos');
    });
  });
  document.querySelectorAll('[data-acuerdos-dia]').forEach(el=>{
    el.addEventListener('click', async ()=>{ await loadAcuerdosDia(el.dataset.acuerdosDia); render(); });
  });
  document.querySelectorAll('[data-termino-abrir]').forEach(el=>{
    el.addEventListener('click', ()=>{
      const [id, tab] = el.dataset.terminoAbrir.split('|');
      const k = findCase(parseInt(id));
      if(k) openModal(k, tab);
    });
  });
  const descargarPlantillaBtn = document.getElementById('descargarPlantillaBtn');
  if(descargarPlantillaBtn){
    descargarPlantillaBtn.addEventListener('click', ()=>{
      const bytes = base64ToUint8Array(PLANTILLA_DOCX_B64);
      const blob = new Blob([bytes], {type:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'});
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = 'Plantilla de demanda.docx';
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      setTimeout(()=> URL.revokeObjectURL(url), 5000);
    });
  }
  const subirPlantillaInput = document.getElementById('subirPlantillaInput');
  if(subirPlantillaInput){
    subirPlantillaInput.addEventListener('change', async (e)=>{
      const file = e.target.files[0];
      if(!file) return;
      const status = document.getElementById('plantillaStatus');
      if(status) status.innerHTML = '<span class="cargando-ola"><span style="animation-delay:0.00s">C</span><span style="animation-delay:0.08s">a</span><span style="animation-delay:0.16s">r</span><span style="animation-delay:0.24s">g</span><span style="animation-delay:0.32s">a</span><span style="animation-delay:0.40s">n</span><span style="animation-delay:0.48s">d</span><span style="animation-delay:0.56s">o</span><span class="cargando-ola-pts"><i style="animation-delay:0.64s"></i><i style="animation-delay:0.72s"></i><i style="animation-delay:0.80s"></i></span></span>';
      const reader = new FileReader();
      reader.onload = async ()=>{
        const b64 = reader.result.split(',')[1];
        await savePlantillaDocx(b64);
        renderViewBody();
      };
      reader.readAsDataURL(file);
    });
  }
  const resetPlantillaBtn = document.getElementById('resetPlantillaBtn');
  if(resetPlantillaBtn){
    resetPlantillaBtn.addEventListener('click', async ()=>{
      if(!confirm('¿Restaurar la plantilla original del despacho? Se perderá la plantilla personalizada actual.')) return;
      await resetPlantillaDocx();
      renderViewBody();
    });
  }
  const nuevaPlantillaInput = document.getElementById('nuevaPlantillaInput');
  if(nuevaPlantillaInput){
    nuevaPlantillaInput.addEventListener('change', ()=>{
      const nombreEl = document.getElementById('nuevaPlantillaNombreArchivo');
      if(nombreEl) nombreEl.textContent = nuevaPlantillaInput.files[0] ? nuevaPlantillaInput.files[0].name : '';
    });
  }
  const agregarPlantillaBtn = document.getElementById('agregarPlantillaBtn');
  if(agregarPlantillaBtn){
    agregarPlantillaBtn.addEventListener('click', ()=>{
      const nombre = document.getElementById('nuevaPlantillaNombre').value.trim();
      const descripcion = document.getElementById('nuevaPlantillaDescripcion').value.trim();
      const input = document.getElementById('nuevaPlantillaInput');
      const status = document.getElementById('nuevaPlantillaStatus');
      const file = input.files[0];
      if(!nombre){ if(status) status.textContent = 'Escribe un nombre para la plantilla.'; return; }
      if(!file){ if(status) status.textContent = 'Elige un archivo .docx.'; return; }
      agregarPlantillaBtn.disabled = true;
      if(status) status.textContent = 'Subiendo...';
      const reader = new FileReader();
      reader.onload = async ()=>{
        try{
          const b64 = reader.result.split(',')[1];
          await api('POST', 'plantillas_create.php', {nombre, descripcion, base64: b64});
          await loadPlantillasLib();
          renderViewBody();
        }catch(err){
          if(status) status.textContent = 'Error: ' + err.message;
          agregarPlantillaBtn.disabled = false;
        }
      };
      reader.readAsDataURL(file);
    });
  }
  document.querySelectorAll('[data-descargar-plantilla]').forEach(btn=>{
    btn.addEventListener('click', async ()=>{
      const id = parseInt(btn.dataset.descargarPlantilla);
      btn.disabled = true;
      try{
        const d = await api('GET', 'plantillas_get.php?id=' + id);
        const bytes = base64ToUint8Array(d.base64);
        const blob = new Blob([bytes], {type:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'});
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = (btn.dataset.nombrePlantilla || d.nombre) + '.docx';
        document.body.appendChild(a); a.click(); document.body.removeChild(a);
        setTimeout(()=> URL.revokeObjectURL(url), 5000);
      }catch(err){ alert('No se pudo descargar: ' + err.message); }
      finally{ btn.disabled = false; }
    });
  });
  document.querySelectorAll('[data-delete-plantilla]').forEach(btn=>{
    btn.addEventListener('click', async ()=>{
      const id = parseInt(btn.dataset.deletePlantilla);
      const p = PLANTILLAS_LIB.find(x=>x.id===id);
      if(!confirm('¿Eliminar la plantilla "'+(p?p.nombre:'')+'"? Esta acción no se puede deshacer.')) return;
      try{
        await api('POST', 'plantillas_delete.php', {id});
        await loadPlantillasLib();
        renderViewBody();
      }catch(err){ alert('No se pudo eliminar: ' + err.message); }
    });
  });
  const nuevoBtn = document.getElementById('nuevoExpedienteBtn');
  if(nuevoBtn){
    nuevoBtn.addEventListener('click', async ()=>{
      nuevoBtn.disabled = true;
      try{
        const datosNuevo = {};
        if(CURRENT_USER.role === 'Administrador'){
          const socio = await elegirSocioParaNuevo();
          if(!socio) return;
          datosNuevo.abogado_id = socio;
        }
        const creado = await api('POST', 'expedientes_create.php', datosNuevo);
        await refreshBootstrap();
        MODAL_TAB = 'editar';
        const nuevo = findCase(creado.id);
        renderViewBody();
        if(nuevo) openModal(nuevo);
      }catch(err){ alert('No se pudo crear el expediente: ' + err.message); }
      finally{ nuevoBtn.disabled = false; }
    });
  }
  const nuevoIABtn = document.getElementById('nuevoExpedienteIABtn');
  if(nuevoIABtn) nuevoIABtn.addEventListener('click', ()=> abrirDatosIA(null));
  const busquedaIAToggleBtn = document.getElementById('busquedaIAToggleBtn');
  if(busquedaIAToggleBtn){
    busquedaIAToggleBtn.addEventListener('click', ()=>{
      BUSQUEDA_IA_ACTIVA = !BUSQUEDA_IA_ACTIVA;
      if(!BUSQUEDA_IA_ACTIVA){ BUSQUEDA_IA_STATE = {cargando:false, resultados:null, error:null}; BUSQUEDA_IA_PREGUNTA = ''; }
      renderViewBody();
    });
  }
  const busquedaIAInput = document.getElementById('busquedaIAInput');
  if(busquedaIAInput){
    busquedaIAInput.addEventListener('input', (e)=>{ BUSQUEDA_IA_PREGUNTA = e.target.value; });
    busquedaIAInput.addEventListener('keydown', (e)=>{ if(e.key==='Enter'){ e.preventDefault(); cargarBusquedaIA(); } });
  }
  const busquedaIABuscarBtn = document.getElementById('busquedaIABuscarBtn');
  if(busquedaIABuscarBtn) busquedaIABuscarBtn.addEventListener('click', ()=> cargarBusquedaIA());
  const busquedaIALimpiarBtn = document.getElementById('busquedaIALimpiarBtn');
  if(busquedaIALimpiarBtn) busquedaIALimpiarBtn.addEventListener('click', ()=>{ BUSQUEDA_IA_STATE = {cargando:false, resultados:null, error:null, respuesta:'', etiqueta:''}; renderViewBody(); });
  document.querySelectorAll('.busquedaRapidaBtn').forEach(b=> b.addEventListener('click', ()=> busquedaRapida(b.dataset.tipo)));
  const busquedaIAConcluidos = document.getElementById('busquedaIAConcluidos');
  if(busquedaIAConcluidos) busquedaIAConcluidos.addEventListener('change', (e)=>{ BUSQUEDA_IA_INCLUIR_CONCLUIDOS = e.target.checked; });
  const generarResumenSemanalBtn = document.getElementById('generarResumenSemanalBtn');
  if(generarResumenSemanalBtn) generarResumenSemanalBtn.addEventListener('click', ()=> cargarResumenSemanal());
  document.querySelectorAll('[data-curso-mes-toggle]').forEach(el=>{
    el.addEventListener('click', ()=>{
      const mes = el.dataset.cursoMesToggle;
      CURSO_MES_ABIERTO = CURSO_MES_ABIERTO === mes ? null : mes;
      renderViewBody();
    });
  });
  const consultarCostosBtn = document.querySelector('[data-consultar-costos]');
  if(consultarCostosBtn) consultarCostosBtn.addEventListener('click', ()=> cargarCostosMensuales());
  const guardarCostosBtn = document.getElementById('guardarCostosBtn');
  if(guardarCostosBtn){
    guardarCostosBtn.addEventListener('click', ()=>{
      const mes = document.getElementById('costoMesInput').value;
      if(!mes){ alert('Elige un mes.'); return; }
      guardarCostosMensuales({
        mes,
        costo_ia: parseFloat(document.getElementById('costoIaInput').value) || 0,
      });
    });
  }
  document.querySelectorAll('[data-editar-costos-mes]').forEach(el=>{
    el.addEventListener('click', ()=>{
      const mesInput = document.getElementById('costoMesInput');
      const iaInput = document.getElementById('costoIaInput');
      if(!mesInput || !iaInput) return;
      mesInput.value = el.dataset.editarCostosMes;
      iaInput.value = el.dataset.costoIa || '';
      mesInput.scrollIntoView({behavior:'smooth', block:'center'});
    });
  });
  document.querySelectorAll('[data-asesoria-mes-toggle]').forEach(el=>{
    el.addEventListener('click', ()=>{
      const mes = el.dataset.asesoriaMesToggle;
      ASESORIA_MES_ABIERTO = ASESORIA_MES_ABIERTO === mes ? null : mes;
      renderViewBody();
    });
  });
  document.querySelectorAll('[data-id]').forEach(el=>{
    el.addEventListener('click', ()=>{
      const id = parseInt(el.dataset.id);
      const k = findCase(id);
      if(k) openModal(k, el.dataset.tab);
    });
  });
  const recientesChip = document.getElementById('recientesChip');
  if(recientesChip) recientesChip.addEventListener('click', ()=>{ ORDEN_RECIENTES = !ORDEN_RECIENTES; renderViewBody(); });
  document.querySelectorAll('.chip[data-s]').forEach(el=>{
    el.addEventListener('click', ()=>{ FILTER_STATUS = el.dataset.s; renderViewBody(); });
  });
  document.querySelectorAll('.chip[data-periodo]').forEach(el=>{
    el.addEventListener('click', ()=>{ INGRESOS_PERIODO = el.dataset.periodo; renderViewBody(); });
  });
  document.querySelectorAll('.chip[data-embudo-periodo]').forEach(el=>{
    el.addEventListener('click', ()=>{
      WA_EMBUDO_PERIODO = el.dataset.embudoPeriodo;
      if(WA_EMBUDO_PERIODO === 'live') whatsappEmbudoLiveTimer();
      if(WA_EMBUDO_PERIODO !== 'personalizado') loadWhatsappEmbudo().then(renderViewBody);
      else renderViewBody();
    });
  });
  const embudoAplicarBtn = document.getElementById('embudoAplicarBtn');
  if(embudoAplicarBtn){
    embudoAplicarBtn.addEventListener('click', ()=>{
      WA_EMBUDO_DESDE = document.getElementById('embudoDesde').value;
      WA_EMBUDO_HASTA = document.getElementById('embudoHasta').value;
      loadWhatsappEmbudo().then(renderViewBody);
    });
  }
  const ingresosAbogadoSelect = document.getElementById('ingresosAbogadoSelect');
  if(ingresosAbogadoSelect){
    ingresosAbogadoSelect.addEventListener('change', ()=>{
      INGRESOS_ABOGADO = ingresosAbogadoSelect.value;
      renderViewBody();
    });
  }
  document.querySelectorAll('[data-agenda-tab]').forEach(el=>{
    el.addEventListener('click', ()=>{
      AGENDA_TAB = el.dataset.agendaTab;
      renderViewBody();
    });
  });
  const actualizarTodosInformesBtn = document.getElementById('actualizarTodosInformesBtn');
  if(actualizarTodosInformesBtn){
    actualizarTodosInformesBtn.addEventListener('click', actualizarTodosLosInformes);
  }
  document.querySelectorAll('[data-agenda-socio]').forEach(el=>{
    el.addEventListener('click', ()=>{
      AGENDA_SOCIO = el.dataset.agendaSocio;
      renderViewBody();
    });
  });
  document.querySelectorAll('[data-cal-nav]').forEach(el=>{
    el.addEventListener('click', ()=>{
      const dir = parseInt(el.dataset.calNav, 10);
      if(AGENDA_CAL_VISTA === 'mes'){
        if(dir === 0){
          const hoy = new Date();
          AGENDA_CAL_MES = {y: hoy.getFullYear(), m: hoy.getMonth()};
        } else if(AGENDA_CAL_MES){
          let {y, m} = AGENDA_CAL_MES;
          m += dir;
          if(m < 0){ m = 11; y--; } else if(m > 11){ m = 0; y++; }
          AGENDA_CAL_MES = {y, m};
        }
      } else {
        // Semana/Día comparten la misma ancla -- navegar de 7 en 7 días o
        // de 1 en 1 según la vista activa.
        if(dir === 0){
          AGENDA_CAL_DIA = dateToISO(new Date());
        } else {
          const paso = AGENDA_CAL_VISTA === 'semana' ? 7 : 1;
          const base = parseDate(AGENDA_CAL_DIA) || new Date();
          AGENDA_CAL_DIA = dateToISO(addDaysDate(base, dir * paso));
        }
      }
      renderViewBody();
    });
  });
  document.querySelectorAll('[data-cal-vista]').forEach(el=>{
    el.addEventListener('click', ()=>{
      AGENDA_CAL_VISTA = el.dataset.calVista;
      renderViewBody();
    });
  });
  document.querySelectorAll('[data-cal-idx]').forEach(el=>{
    el.addEventListener('click', (ev)=>{
      ev.stopPropagation();
      abrirCalPopover(parseInt(el.dataset.calIdx, 10), el);
    });
  });
  const toggleDisponibilidad = document.querySelector('[data-toggle-disponibilidad]');
  if(toggleDisponibilidad){
    toggleDisponibilidad.addEventListener('click', ()=>{
      DISPONIBILIDAD_ABIERTA = !DISPONIBILIDAD_ABIERTA;
      renderViewBody();
    });
  }
  const guardarDisponibilidadBtn = document.getElementById('guardarDisponibilidadBtn');
  if(guardarDisponibilidadBtn){
    guardarDisponibilidadBtn.addEventListener('click', async ()=>{
      const horarios = Array.from(document.querySelectorAll('.disponibilidad-check:checked')).map(cb=>({
        dia_semana: parseInt(cb.dataset.dia, 10),
        hora: parseInt(cb.dataset.hora, 10),
      }));
      guardarDisponibilidadBtn.disabled = true;
      guardarDisponibilidadBtn.textContent = 'Guardando…';
      try{
        await api('POST', 'disponibilidad_guardar.php', {horarios});
        await loadDisponibilidad();
        renderViewBody();
      }catch(err){
        alert('No se pudo guardar tu disponibilidad: ' + err.message);
        guardarDisponibilidadBtn.disabled = false;
        guardarDisponibilidadBtn.textContent = 'Guardar horarios';
      }
    });
  }
  const googleConnectBtn = document.getElementById('googleConnectBtn');
  if(googleConnectBtn){
    googleConnectBtn.addEventListener('click', ()=>{
      window.location.href = API_BASE + 'google_oauth_start.php';
    });
  }
  const googleDisconnectBtn = document.getElementById('googleDisconnectBtn');
  if(googleDisconnectBtn){
    googleDisconnectBtn.addEventListener('click', async ()=>{
      if(!confirm('¿Desconectar tu cuenta de Google Calendar? Se borrarán los eventos que el sistema ya había creado ahí.')) return;
      try{
        const tok = await api('GET', 'google_access_token.php').catch(()=>null);
        if(tok){
          const st = await api('GET', 'google_sync_state.php').catch(()=>({evento_ids:[]}));
          const headers = {'Authorization':'Bearer '+tok.access_token};
          for(const id of (st.evento_ids||[])){
            try{ await fetch('https://www.googleapis.com/calendar/v3/calendars/primary/events/'+id, {method:'DELETE', headers}); }catch(e){}
          }
        }
      }catch(e){}
      await api('POST', 'google_disconnect.php');
      await loadGoogleStatus();
      renderViewBody();
    });
  }
  const googleSyncBtn = document.getElementById('googleSyncBtn');
  if(googleSyncBtn){
    googleSyncBtn.addEventListener('click', async ()=>{
      const status = document.getElementById('googleSyncStatus');
      googleSyncBtn.disabled = true;
      if(status) status.textContent = 'Sincronizando...';
      try{
        const r = await sincronizarGoogleCalendar((n,total)=>{ if(status) status.textContent = `Sincronizando ${n}/${total}...`; });
        if(status) status.textContent = `Listo ✓ ${r.sincronizados} evento(s) actualizados${r.borrados?`, ${r.borrados} quitado(s)`:''}${r.fallos?`, ${r.fallos} con error`:''}.`;
      }catch(err){
        if(status) status.textContent = 'Error: ' + err.message;
      } finally {
        googleSyncBtn.disabled = false;
      }
    });
  }
  if(VIEW==='ingresos' && typeof vpdBind==='function') vpdBind();
  const aplicarPeriodoBtn = document.getElementById('aplicarPeriodoBtn');
  if(aplicarPeriodoBtn){
    aplicarPeriodoBtn.addEventListener('click', ()=>{
      INGRESOS_DESDE = document.getElementById('ingresosDesde').value;
      INGRESOS_HASTA = document.getElementById('ingresosHasta').value;
      renderViewBody();
    });
  }
  document.querySelectorAll('.socio-liquidado-check').forEach(el=>{
    el.addEventListener('change', async ()=>{
      const kid = parseInt(el.dataset.kid);
      const idx = parseInt(el.dataset.idx);
      const meta = getMeta(kid);
      const pagos = meta.pagos || [];
      if(!pagos[idx]) return;
      const valorNuevo = el.checked;
      pagos[idx].socio_liquidado = valorNuevo;
      el.disabled = true;
      try{
        await api('POST', 'expedientes_update_pagos.php', {id:kid, pagos});
        renderViewBody();
      }catch(err){
        pagos[idx].socio_liquidado = !valorNuevo;
        el.checked = !valorNuevo;
        el.disabled = false;
        alert('No se pudo guardar: ' + err.message);
      }
    });
  });
  document.querySelectorAll('[data-demandado]').forEach(el=>{
    el.addEventListener('click', ()=>{
      SEARCH_TERM = el.dataset.demandado;
      FILTER_STATUS = 'todos';
      VIEW = 'expedientes';
      render();
    });
  });
  document.querySelectorAll('[data-preview]').forEach(el=>{
    el.addEventListener('click', ()=>{
      const id = parseInt(el.dataset.preview);
      const k = findCase(id);
      if(k) openClientPreviewModal(k);
    });
  });
  document.querySelectorAll('.agenda-complete').forEach(btn=>{
    btn.addEventListener('click', async (ev)=>{
      ev.stopPropagation();
      const kid = parseInt(btn.dataset.kid);
      const action = btn.dataset.action;
      const idx = btn.dataset.idx !== '' ? parseInt(btn.dataset.idx) : null;
      const k = findCase(kid);
      const meta = getMeta(kid);
      try{
        if(action === 'pago'){
          let pagos = meta.pagos;
          if(!pagos || !pagos.length){
            const fechas = extractFechasMencionadas(k.ultima_nota);
            pagos = fechas.length ? fechas.map(f=>({fecha:f, monto:'', cobrado:false})) : [];
          }
          if(pagos[idx]) { pagos[idx].cobrado = true; pagos[idx].fecha_cobro = pagos[idx].fecha_cobro || dateToISO(new Date()); }
          await api('POST', 'expedientes_update_pagos.php', {id:kid, pagos});
        } else if(action === 'demanda'){
          const etapas = Object.assign({}, meta.etapas);
          etapas.demanda_presentada = {fecha: dateToISO(new Date())};
          await api('POST', 'expedientes_update_etapas.php', {id:kid, etapas});
        } else if(action === 'amparo'){
          await api('POST', 'expedientes_update_amparo.php', {id:kid, amparo_activo:true, amparo_presentado:true, amparo_fecha_notif: meta.amparo_fecha_notif, amparo_tribunal: meta.amparo_tribunal||'', amparo_expediente: meta.amparo_expediente||'', amparo_notas: meta.amparo_notas});
        } else if(action === 'amparo_instancia'){
          const ins = amparoInstanciasDeMeta(meta).map(x=> Object.assign({}, x));
          if(ins[idx]){ ins[idx].presentado = true; ins[idx].fecha_presentacion = ins[idx].fecha_presentacion || dateToISO(new Date()); }
          await api('POST', 'expedientes_update_amparo.php', {id:kid, amparo_activo: meta.amparo_activo, amparo_fecha_notif: meta.amparo_fecha_notif, amparo_instancias: ins, amparo_notas: meta.amparo_notas});
        } else if(action === 'pendiente'){
          const items = meta.pendientes || [];
          if(items[idx]) items[idx].cumplido = true;
          await api('POST', 'expedientes_update_pendientes.php', {id:kid, pendientes: items});
        } else if(action === 'abrir_etapas' || action === 'pendiente_generico'){
          MODAL_TAB = 'etapas';
          openModal(k);
          return;
        } else if(action === 'ver_informe'){
          openModal(k, 'resumen');
          return;
        }
        await refreshBootstrap();
        syncGoogleIfConnected();
        renderViewBody();
      }catch(err){ alert('No se pudo actualizar: ' + err.message); }
    });
  });
  document.querySelectorAll('[data-aviso-mark]').forEach(btn=>{
    btn.addEventListener('click', async (ev)=>{
      ev.stopPropagation();
      try{
        await api('POST', 'avisos_mark.php', {id: parseInt(btn.dataset.avisoMark), estado: btn.dataset.estado});
        await loadAvisosBoletin();
        if(ACTIVE_CASE){
          ACTIVE_CASE = findCase(ACTIVE_CASE.id);
          renderModal();
        }
        renderViewBody();
      }catch(err){ alert('No se pudo actualizar: ' + err.message); }
    });
  });
  document.querySelectorAll('[data-aviso-borrar-doc]').forEach(btn=>{
    btn.addEventListener('click', async (ev)=>{
      ev.stopPropagation();
      if(!confirm('¿Borrar el documento subido por el robot para este aviso? Esta acción no se puede deshacer (por ejemplo, si el robot subió el PDF equivocado).')) return;
      try{
        await api('POST', 'documentos_delete.php', {id: parseInt(btn.dataset.documentoId)});
        await api('POST', 'avisos_mark.php', {id: parseInt(btn.dataset.avisoBorrarDoc), estado: 'descartado'});
        await loadAvisosBoletin();
        if(ACTIVE_CASE){
          ACTIVE_CASE = findCase(ACTIVE_CASE.id);
          await loadDocumentos(ACTIVE_CASE.id);
          renderModal();
        }
        renderViewBody();
      }catch(err){ alert('No se pudo borrar: ' + err.message); }
    });
  });
  document.querySelectorAll('[data-supervisor-responder]').forEach(btn=>{
    btn.addEventListener('click', async (ev)=>{
      ev.stopPropagation();
      const card = btn.closest('[data-supervisor-pregunta-id]');
      const textarea = card ? card.querySelector('.supervisor-respuesta-input') : null;
      const archivoInput = card ? card.querySelector('.supervisor-respuesta-archivo') : null;
      const respuesta = textarea ? textarea.value.trim() : '';
      const archivo = archivoInput && archivoInput.files[0] ? archivoInput.files[0] : null;
      if(!respuesta && !archivo){ alert('Escribe una respuesta o adjunta un documento primero.'); return; }
      btn.disabled = true;
      btn.textContent = 'Enviando...';
      try{
        const fd = new FormData();
        fd.append('id', String(parseInt(btn.dataset.supervisorResponder)));
        fd.append('respuesta', respuesta);
        if(archivo) fd.append('archivo', archivo);
        const opts = {method:'POST', body: fd, credentials:'same-origin', headers:{}};
        if(CSRF_TOKEN) opts.headers['X-CSRF-Token'] = CSRF_TOKEN;
        const res = await fetch(API_BASE + 'supervisor_pregunta_responder.php', opts);
        const json = await res.json();
        if(!json || json.ok !== true) throw new Error((json && json.error) || ('Error del servidor ('+res.status+').'));
        // (6-dic-2026) Pregunta de un dato que no coincide: el servidor dice qué quedó guardado.
        if(json.data && json.data.mensaje){ alert(json.data.mensaje); if(json.data.aplicado) await refreshBootstrap(); }
        await loadSupervisorPreguntas();
        if(ACTIVE_CASE){
          ACTIVE_CASE = findCase(ACTIVE_CASE.id);
          await loadDocumentos(ACTIVE_CASE.id);
          renderModal();
        }
        renderViewBody();
      }catch(err){
        alert('No se pudo enviar: ' + err.message);
        btn.disabled = false;
        btn.textContent = 'Responder';
      }
    });
  });
  // Confirmar/descartar una sugerencia de Google Calendar (11 nov 2026) --
  // siempre requiere este tap, nunca se aplica sola.
  document.querySelectorAll('[data-calendario-sugerencia-aplicar], [data-calendario-sugerencia-descartar]').forEach(btn=>{
    btn.addEventListener('click', async (ev)=>{
      ev.stopPropagation();
      const aplicar = btn.hasAttribute('data-calendario-sugerencia-aplicar');
      const id = parseInt(aplicar ? btn.dataset.calendarioSugerenciaAplicar : btn.dataset.calendarioSugerenciaDescartar);
      btn.disabled = true;
      try{
        await api('POST', 'google_calendario_sugerencia_resolver.php', {id, aplicar});
        await loadGoogleCalendarioSugerencias();
        if(ACTIVE_CASE){ ACTIVE_CASE = findCase(ACTIVE_CASE.id); renderModal(); }
        renderViewBody();
      }catch(err){ alert('No se pudo guardar: ' + err.message); btn.disabled = false; }
    });
  });
  // Descartar una irregularidad (12 nov 2026) -- "Corregir" no pasa por
  // aquí, es solo el [data-id] genérico que abre el expediente.
  document.querySelectorAll('[data-irregularidad-descartar]').forEach(btn=>{
    btn.addEventListener('click', async (ev)=>{
      ev.stopPropagation();
      const id = parseInt(btn.dataset.irregularidadDescartar);
      btn.disabled = true;
      try{
        await api('POST', 'qa_irregularidad_resolver.php', {id});
        await loadIrregularidades();
        renderViewBody();
      }catch(err){ alert('No se pudo guardar: ' + err.message); btn.disabled = false; }
    });
  });
  // Se abrió el sistema desde el push de una pregunta nueva
  // (abrirPreguntaDesdeNotificacion()) -- ya se renderizó "Preguntas al
  // abogado" con el HTML en el DOM, así que recién aquí se puede hacer
  // scroll y enfocar la tarjeta correcta. Se limpia después de usarse una
  // sola vez.
  if(PREGUNTA_ENFOCAR && VIEW === 'preguntas_abogado'){
    const card = document.querySelector(`[data-supervisor-pregunta-id="${PREGUNTA_ENFOCAR}"]`);
    if(card){
      card.scrollIntoView({behavior:'smooth', block:'center'});
      const textarea = card.querySelector('.supervisor-respuesta-input');
      if(textarea) textarea.focus();
    }
    PREGUNTA_ENFOCAR = null;
  }
  document.querySelectorAll('[data-prospecto-abrir]').forEach(el=>{
    el.addEventListener('click', async ()=>{
      const id = parseInt(el.dataset.prospectoAbrir);
      const p = PROSPECTOS.find(x=>x.id===id);
      if(!p) return;
      await loadProspectoMensajes(p.telefono);
      abrirProspectoModal(id);
      if(p.mensaje_nuevo){
        p.mensaje_nuevo = false;
        api('POST', 'prospectos_update.php', {id, marcar_visto: true}).catch(()=>{});
      }
    });
  });
  document.querySelectorAll('[data-prospecto-descartar-rapido]').forEach(el=>{
    el.addEventListener('click', async (e)=>{
      e.stopPropagation();
      if(!confirm('¿Descartar este prospecto? El bot le sigue contestando normal si vuelve a escribir — esto solo indica que el despacho no toma el caso.')) return;
      const id = parseInt(el.dataset.prospectoDescartarRapido);
      el.disabled = true;
      try{
        await api('POST', 'prospectos_update.php', {id, estatus: 'descartado'});
        await loadProspectos();
        renderViewBody();
      }catch(err){
        alert('No se pudo descartar: ' + err.message);
        el.disabled = false;
      }
    });
  });
  document.querySelectorAll('[data-cita-telefono]').forEach(el=>{
    el.addEventListener('click', async ()=>{
      // Una cita agendada casi siempre tiene un prospecto detrás (se creó
      // al mostrar interés en la asesoría) — se abre ese modal completo
      // (resumen del caso, cambiar estatus, turnar, enviar mensaje) en vez
      // del visor de solo lectura, para no tener que ir a buscarlo aparte
      // en "Prospectos (WhatsApp)". Si por alguna razón no hay prospecto
      // para ese teléfono, se cae de vuelta al visor simple de siempre.
      const p = PROSPECTOS.find(x=>x.telefono===el.dataset.citaTelefono);
      if(p){
        await loadProspectoMensajes(p.telefono);
        abrirProspectoModal(p.id);
        if(p.mensaje_nuevo){
          p.mensaje_nuevo = false;
          api('POST', 'prospectos_update.php', {id: p.id, marcar_visto: true}).catch(()=>{});
        }
      } else {
        abrirCitaConversacionModal(el.dataset.citaTelefono, el.dataset.citaNombre);
      }
    });
  });
  document.querySelectorAll('.cita-atendida-btn').forEach(el=>{
    el.addEventListener('click', async (e)=>{
      e.stopPropagation();
      const id = parseInt(el.dataset.citaId);
      if(!confirm('¿La llamada sí se realizó?\n\nAl marcarla, al cliente le llega por WhatsApp: "Tu asesoría legal telefónica de máximo 1 hora con el Lic. Rubén Buerhend se realizó con éxito hoy (fecha), a las (hora), con llamada del 55 7991 3025 a tu número ... Gracias por tu confianza". Queda como prueba ante Mercado Pago.')) return;
      el.disabled = true;
      try{
        const r = await api('POST', 'citas_marcar_atendida.php', {id});
        if(r && r.constancia === 'no_enviada'){
          alert('Quedó marcada como atendida, pero WhatsApp no dejó mandarle el mensaje. Si pasaron más de 24 h desde su último mensaje, falta que Meta apruebe la plantilla (constancia_asesoria / asesoria_no_contesto). Mándale captura de esto a Claude.');
        }
        await loadCitas();
        renderViewBody();
      }catch(err){
        alert('No se pudo marcar: ' + err.message);
        el.disabled = false;
      }
    });
  });
  document.querySelectorAll('.cita-nocontesto-btn').forEach(el=>{
    el.addEventListener('click', async (e)=>{
      e.stopPropagation();
      const id = parseInt(el.dataset.citaId);
      if(!confirm('¿Le marcaste 2 veces a la hora acordada y no contestó?\n\nAl cliente le llega por WhatsApp: "Hoy (fecha), a las (hora), hora de tu asesoría legal telefónica pagada, el Lic. Rubén Buerhend te llamó 2 veces del 55 7991 3025 a tu número ... y no fue posible contactarte. Como se indicó al confirmar tu pago, en ese caso no aplica devolución ni reprogramación."\n\nToma captura del registro de llamadas de tu celular: es tu mejor prueba.')) return;
      el.disabled = true;
      try{
        const r = await api('POST', 'citas_marcar_atendida.php', {id, resultado:'no_contesto'});
        if(r && r.constancia === 'no_enviada'){
          alert('Quedó registrado que no contestó, pero WhatsApp no dejó mandarle el mensaje. Si pasaron más de 24 h desde su último mensaje, falta que Meta apruebe la plantilla (constancia_asesoria / asesoria_no_contesto). Mándale captura de esto a Claude.');
        }
        await loadCitas();
        renderViewBody();
      }catch(err){
        alert('No se pudo registrar: ' + err.message);
        el.disabled = false;
      }
    });
  });
  document.querySelectorAll('.cita-cancelar-btn').forEach(el=>{
    el.addEventListener('click', async (e)=>{
      e.stopPropagation();
      if(!confirm('¿Cancelar esta asesoría? El horario se libera de inmediato para que alguien más lo pueda apartar. Esto no avisa nada al cliente por WhatsApp — si hace falta, escríbele tú directo.')) return;
      const id = parseInt(el.dataset.citaId);
      el.disabled = true;
      try{
        await api('POST', 'citas_cancelar.php', {id});
        await loadCitas();
        renderViewBody();
      }catch(err){
        alert('No se pudo cancelar: ' + err.message);
        el.disabled = false;
      }
    });
  });
  const prospectosToggleAtendidos = document.querySelector('[data-prospectos-toggle-atendidos]');
  if(prospectosToggleAtendidos){
    prospectosToggleAtendidos.addEventListener('click', ()=>{
      PROSPECTOS_MOSTRAR_ATENDIDOS = !PROSPECTOS_MOSTRAR_ATENDIDOS;
      renderViewBody();
    });
  }
  document.querySelectorAll('[data-prospectos-tab]').forEach(el=>{
    el.addEventListener('click', ()=>{
      PROSPECTOS_TAB = el.dataset.prospectosTab;
      renderViewBody();
    });
  });
  document.querySelectorAll('[data-conversacion-abrir]').forEach(el=>{
    el.addEventListener('click', async ()=>{
      const telefono = el.dataset.conversacionAbrir;
      await Promise.all([loadConversacionMensajes(telefono), loadConversacionResumen(telefono)]);
      abrirConversacionModal(telefono);
    });
  });
  bindResumenEjecutivoEvents();
  bindJurisprudenciaEvents();
  const reintentarLoteBtn = document.getElementById('reintentarLoteBtn');
  if(reintentarLoteBtn){
    reintentarLoteBtn.addEventListener('click', async ()=>{
      REINTENTO_EN_PROGRESO = true;
      REINTENTO_PROGRESO_TXT = 'Reintentando respuestas fallidas...';
      renderViewBody();
      let motivosFallo = {}; // motivo -> cuántas veces pasó, para el resumen final
      let atorado = false;
      try{
        let restantes = Infinity;
        let restantesAnterior = Infinity;
        let totalOk = 0, totalFallo = 0;
        while(restantes > 0){
          const d = await api('POST', 'conversaciones_reintentar.php', {lote:true, tamano:3});
          totalOk += d.resultados.filter(r=>r.ok).length;
          totalFallo += d.resultados.filter(r=>!r.ok).length;
          d.resultados.filter(r=>!r.ok).forEach(r=>{
            motivosFallo[r.motivo] = (motivosFallo[r.motivo]||0) + 1;
          });
          restantes = d.restantes;
          REINTENTO_PROGRESO_TXT = `Reintentando... ${totalOk} contestadas, ${totalFallo} sin poder contestar, ${restantes} pendientes.`;
          renderViewBody();
          if(d.resultados.length === 0) break; // no debería pasar, pero evita loop infinito
          // Si nadie se contestó en esta vuelta y el número de pendientes no bajó,
          // son casos que se van a quedar fallando siempre (ej. sin saldo de
          // Anthropic) — seguir insistiendo solo gastaría llamadas a la API sin
          // avanzar, así que nos detenemos y lo explicamos en el resumen.
          if(d.resultados.every(r=>!r.ok) && restantes === restantesAnterior){
            atorado = true;
            break;
          }
          restantesAnterior = restantes;
        }
        await loadConversaciones();
        const resumenMotivos = Object.entries(motivosFallo).map(([m,n])=>`• ${n}× ${m}`).join('\n');
        let mensaje = `Reintento terminado: ${totalOk} conversación${totalOk===1?'':'es'} contestada${totalOk===1?'':'s'}, ${totalFallo} sin poder contestar.`;
        if(resumenMotivos) mensaje += `\n\nMotivos de las que no se pudieron:\n${resumenMotivos}`;
        if(atorado) mensaje += `\n\nSe detuvo porque las restantes van a seguir fallando por la misma razón — dale clic de nuevo cuando esté resuelto.`;
        if(totalOk > 0 || totalFallo > 0) alert(mensaje);
      }catch(err){
        alert('No se pudo completar el reintento en lote: ' + err.message);
      }finally{
        REINTENTO_EN_PROGRESO = false;
        REINTENTO_PROGRESO_TXT = "";
        renderViewBody();
      }
    });
  }
  document.querySelectorAll('[data-rename-btn]').forEach(btn=>{
    btn.addEventListener('click', async ()=>{
      const id = parseInt(btn.dataset.renameBtn);
      const u = USUARIOS_ADMIN.find(x=>x.id===id);
      const nuevo = prompt("Nuevo nombre para "+u.nombre+":", u.nombre);
      if(!nuevo || !nuevo.trim()) return;
      try{
        await api('POST', 'usuarios_rename.php', {id, nombre: nuevo.trim()});
        if(CURRENT_USER && CURRENT_USER.id === id) CURRENT_USER.name = nuevo.trim();
        await refreshBootstrap();
        renderViewBody();
      }catch(err){ alert('No se pudo renombrar: ' + err.message); }
    });
  });
  document.querySelectorAll('[data-resetpass-btn]').forEach(btn=>{
    btn.addEventListener('click', async ()=>{
      const id = parseInt(btn.dataset.resetpassBtn);
      const u = USUARIOS_ADMIN.find(x=>x.id===id);
      if(!confirm('¿Restablecer la contraseña de "'+u.nombre+'"? Se generará una contraseña temporal nueva.')) return;
      try{
        const r = await api('POST', 'usuarios_reset_password.php', {id});
        alert('Contraseña temporal para '+u.nombre+':\n\n'+r.temp_password+'\n\nCompártela por un medio seguro. Se le pedirá cambiarla en su próximo ingreso.');
        await loadUsuariosAdmin();
        renderViewBody();
      }catch(err){ alert('No se pudo restablecer: ' + err.message); }
    });
  });
  document.querySelectorAll('[data-toggle-activo]').forEach(btn=>{
    btn.addEventListener('click', async ()=>{
      const id = parseInt(btn.dataset.toggleActivo);
      const activo = btn.dataset.activo === '1';
      const u = USUARIOS_ADMIN.find(x=>x.id===id);
      const verbo = activo ? 'desactivar' : 'activar';
      if(!confirm('¿Seguro que quieres '+verbo+' a "'+u.nombre+'"?')) return;
      try{
        await api('POST', 'usuarios_set_activo.php', {id, activo: !activo});
        await refreshBootstrap();
        renderViewBody();
      }catch(err){ alert('No se pudo actualizar: ' + err.message); }
    });
  });
  const reporteEjecutivoBtn = document.getElementById('reporteEjecutivoBtn');
  if(reporteEjecutivoBtn) reporteEjecutivoBtn.addEventListener('click', abrirReporteEjecutivoPDF);
  const descargarRespaldoBtn = document.getElementById('descargarRespaldoBtn');
  if(descargarRespaldoBtn) descargarRespaldoBtn.addEventListener('click', exportarRespaldo);
  document.querySelectorAll('[data-bot-revision-abrir]').forEach(el=>{
    el.addEventListener('click', ()=> abrirConversacionDesdeNotificacion(el.dataset.botRevisionAbrir));
  });
  document.querySelectorAll('[data-bot-revision-resolver]').forEach(el=>{
    el.addEventListener('click', async ()=>{
      el.disabled = true;
      try{
        await api('POST', 'bot_revision_resolver.php', {id: Number(el.dataset.botRevisionResolver), estado: el.dataset.estado});
        BOT_REVISIONES = BOT_REVISIONES.filter(r=> String(r.id) !== el.dataset.botRevisionResolver);
        renderViewBody();
      }catch(err){ el.disabled = false; alert('No se pudo guardar: ' + err.message); }
    });
  });
  const cargarCalendariosGoogleBtn = document.getElementById('cargarCalendariosGoogleBtn');
  if(cargarCalendariosGoogleBtn){
    cargarCalendariosGoogleBtn.addEventListener('click', async ()=>{
      cargarCalendariosGoogleBtn.disabled = true;
      cargarCalendariosGoogleBtn.innerHTML = '<span class="cargando-ola"><span style="animation-delay:0.00s">C</span><span style="animation-delay:0.08s">a</span><span style="animation-delay:0.16s">r</span><span style="animation-delay:0.24s">g</span><span style="animation-delay:0.32s">a</span><span style="animation-delay:0.40s">n</span><span style="animation-delay:0.48s">d</span><span style="animation-delay:0.56s">o</span><span class="cargando-ola-pts"><i style="animation-delay:0.64s"></i><i style="animation-delay:0.72s"></i><i style="animation-delay:0.80s"></i></span></span>';
      try{
        const d = await api('GET', 'google_calendarios_disponibles.php');
        GOOGLE_CALENDARIOS_DISPONIBLES = d.calendarios;
        renderViewBody();
      }catch(err){ alert('No se pudo cargar: ' + err.message); }
      finally{ cargarCalendariosGoogleBtn.disabled = false; cargarCalendariosGoogleBtn.textContent = 'Actualizar lista'; }
    });
  }
  document.querySelectorAll('[data-calendario-mapeo-guardar]').forEach(btn=>{
    btn.addEventListener('click', async ()=>{
      const sel = btn.previousElementSibling;
      if(!sel || !sel.classList.contains('calendario-google-abogado-select')) return;
      const calendarId = sel.dataset.calendarId;
      const nombreCalendario = sel.dataset.calendarNombre;
      const abogadoId = parseInt(sel.value);
      if(!abogadoId){ alert('Elige a qué abogado corresponde este calendario primero.'); return; }
      btn.disabled = true;
      try{
        await api('POST', 'google_calendarios_mapeo_set.php', {calendar_id: calendarId, nombre_calendario: nombreCalendario, abogado_id: abogadoId});
        await loadGoogleCalendariosMapeo();
        renderViewBody();
      }catch(err){ alert('No se pudo guardar: ' + err.message); btn.disabled = false; }
    });
  });
  document.querySelectorAll('[data-calendario-mapeo-quitar]').forEach(btn=>{
    btn.addEventListener('click', async ()=>{
      if(!confirm('¿Dejar de vigilar este calendario? Las sugerencias ya aplicadas no se tocan.')) return;
      btn.disabled = true;
      try{
        await api('POST', 'google_calendarios_mapeo_delete.php', {id: parseInt(btn.dataset.calendarioMapeoQuitar)});
        await loadGoogleCalendariosMapeo();
        renderViewBody();
      }catch(err){ alert('No se pudo quitar: ' + err.message); btn.disabled = false; }
    });
  });
  const addBtn = document.getElementById('addLawyerBtn2');
  if(addBtn) addBtn.addEventListener('click', async ()=>{
    const name = prompt("Nombre completo del socio/a a agregar:");
    if(!name || !name.trim()) return;
    const email = prompt("Correo electrónico de "+name.trim()+" (será su usuario para entrar):");
    if(!email || !email.trim()) return;
    try{
      const r = await api('POST', 'usuarios_create.php', {nombre:name.trim(), email:email.trim(), rol:'abogado'});
      alert('Cuenta creada para '+r.nombre+'.\n\nCorreo: '+r.email+'\nContraseña temporal: '+r.temp_password+'\n\nCompártesela por un medio seguro (no por este sistema). Se le pedirá cambiarla en su primer ingreso.');
      await refreshBootstrap();
      renderViewBody();
    }catch(err){ alert('No se pudo crear la cuenta: ' + err.message); }
  });
  const salarioMinimoForm = document.getElementById('salarioMinimoForm');
  if(salarioMinimoForm){
    salarioMinimoForm.addEventListener('submit', async (e)=>{
      e.preventDefault();
      const v = parseFloat(document.getElementById('salarioMinimoInput').value);
      const vf = parseFloat(document.getElementById('salarioMinimoFronteraInput').value);
      if(isNaN(v) || v <= 0 || isNaN(vf) || vf <= 0){ alert('Captura salarios mínimos diarios válidos.'); return; }
      try{
        await saveConfiguracion('salario_minimo_diario', v.toFixed(2));
        await saveConfiguracion('salario_minimo_diario_frontera', vf.toFixed(2));
        SALARIO_MINIMO_DIARIO = v;
        SALARIO_MINIMO_FRONTERA = vf;
        alert('Salario mínimo actualizado. La prima de antigüedad de todos los asuntos se recalculará con este valor.');
        renderViewBody();
      }catch(err){ alert('No se pudo guardar: ' + err.message); }
    });
  }
  const jornadaMaximaForm = document.getElementById('jornadaMaximaForm');
  if(jornadaMaximaForm){
    jornadaMaximaForm.addEventListener('submit', async (e)=>{
      e.preventDefault();
      const vd = parseFloat(document.getElementById('jornadaDiurnaInput').value);
      const vn = parseFloat(document.getElementById('jornadaNocturnaInput').value);
      const vm = parseFloat(document.getElementById('jornadaMixtaInput').value);
      if([vd,vn,vm].some(v=>isNaN(v) || v<=0)){ alert('Captura las 3 jornadas máximas con un número válido.'); return; }
      try{
        await saveConfiguracion('jornada_maxima_diurna', vd);
        await saveConfiguracion('jornada_maxima_nocturna', vn);
        await saveConfiguracion('jornada_maxima_mixta', vm);
        JORNADA_MAXIMA = {diurna: vd, nocturna: vn, mixta: vm};
        alert('Jornada máxima actualizada. Los documentos de demanda que generes de aquí en adelante usarán este valor.');
        renderViewBody();
      }catch(err){ alert('No se pudo guardar: ' + err.message); }
    });
  }
  const addDiaInhabilForm = document.getElementById('addDiaInhabilForm');
  if(addDiaInhabilForm){
    addDiaInhabilForm.addEventListener('submit', async (e)=>{
      e.preventDefault();
      const fecha = document.getElementById('diaInhabilFecha').value;
      const descripcion = document.getElementById('diaInhabilDescripcion').value.trim();
      const ambito = document.getElementById('diaInhabilAmbito').value;
      if(!fecha || !descripcion) return;
      try{
        await api('POST', 'dias_inhabiles_create.php', {fecha, descripcion, ambito});
        await loadDiasInhabiles();
        renderViewBody();
      }catch(err){ alert('No se pudo agregar: ' + err.message); }
    });
  }
  document.querySelectorAll('[data-delete-diainhabil]').forEach(btn=>{
    btn.addEventListener('click', async ()=>{
      const id = parseInt(btn.dataset.deleteDiainhabil);
      const d = DIAS_INHABILES.find(x=>x.id===id);
      if(!confirm('¿Quitar "'+(d?d.descripcion:'')+'" ('+fmtDate(d?d.fecha:'')+') del calendario de días inhábiles?')) return;
      try{
        await api('POST', 'dias_inhabiles_delete.php', {id});
        await loadDiasInhabiles();
        renderViewBody();
      }catch(err){ alert('No se pudo quitar: ' + err.message); }
    });
  });
  const savePjfCredencialesBtn = document.getElementById('savePjfCredencialesBtn');
  if(savePjfCredencialesBtn){
    savePjfCredencialesBtn.addEventListener('click', async ()=>{
      const pjf_usuario = document.getElementById('pjfUsuarioInput').value.trim();
      const pjf_password = document.getElementById('pjfPasswordInput').value;
      if(!pjf_usuario || !pjf_password){ alert('Escribe tu usuario y tu contraseña del Portal Federal.'); return; }
      savePjfCredencialesBtn.disabled = true;
      try{
        await api('POST', 'pjf_credenciales_set.php', {pjf_usuario, pjf_password});
        await loadPjfCredenciales();
        renderViewBody();
      }catch(err){ alert('No se pudo guardar: ' + err.message); }
      finally{ savePjfCredencialesBtn.disabled = false; }
    });
  }
  const borrarPjfCredencialesBtn = document.getElementById('borrarPjfCredencialesBtn');
  if(borrarPjfCredencialesBtn){
    borrarPjfCredencialesBtn.addEventListener('click', async ()=>{
      if(!confirm('¿Quitar tu cuenta guardada del Portal Federal? El robot dejará de revisar tus casos federales hasta que la vuelvas a capturar.')) return;
      try{
        await api('POST', 'pjf_credenciales_set.php', {borrar: true});
        await loadPjfCredenciales();
        renderViewBody();
      }catch(err){ alert('No se pudo quitar: ' + err.message); }
    });
  }
  const saveEdomexCorreoCredencialesBtn = document.getElementById('saveEdomexCorreoCredencialesBtn');
  if(saveEdomexCorreoCredencialesBtn){
    saveEdomexCorreoCredencialesBtn.addEventListener('click', async ()=>{
      const edomex_correo_usuario = document.getElementById('edomexCorreoUsuarioInput').value.trim();
      const edomex_correo_password = document.getElementById('edomexCorreoPasswordInput').value;
      if(!edomex_correo_usuario || !edomex_correo_password){ alert('Escribe tu usuario y tu contraseña del correo de notificaciones.'); return; }
      saveEdomexCorreoCredencialesBtn.disabled = true;
      try{
        await api('POST', 'edomex_correo_credenciales_set.php', {edomex_correo_usuario, edomex_correo_password});
        await loadEdomexCorreoCredenciales();
        renderViewBody();
      }catch(err){ alert('No se pudo guardar: ' + err.message); }
      finally{ saveEdomexCorreoCredencialesBtn.disabled = false; }
    });
  }
  const borrarEdomexCorreoCredencialesBtn = document.getElementById('borrarEdomexCorreoCredencialesBtn');
  if(borrarEdomexCorreoCredencialesBtn){
    borrarEdomexCorreoCredencialesBtn.addEventListener('click', async ()=>{
      if(!confirm('¿Quitar tu cuenta guardada del correo de notificaciones de Edomex? El robot dejará de revisar tu bandeja hasta que la vuelvas a capturar.')) return;
      try{
        await api('POST', 'edomex_correo_credenciales_set.php', {borrar: true});
        await loadEdomexCorreoCredenciales();
        renderViewBody();
      }catch(err){ alert('No se pudo quitar: ' + err.message); }
    });
  }
  const saveCdmxBuzonCredencialesBtn = document.getElementById('saveCdmxBuzonCredencialesBtn');
  if(saveCdmxBuzonCredencialesBtn){
    saveCdmxBuzonCredencialesBtn.addEventListener('click', async ()=>{
      const cdmx_buzon_usuario = document.getElementById('cdmxBuzonUsuarioInput').value.trim();
      const cdmx_buzon_password = document.getElementById('cdmxBuzonPasswordInput').value;
      if(!cdmx_buzon_usuario || !cdmx_buzon_password){ alert('Escribe tu correo y tu contraseña del Buzón Electrónico Laboral.'); return; }
      saveCdmxBuzonCredencialesBtn.disabled = true;
      try{
        await api('POST', 'cdmx_buzon_credenciales_set.php', {cdmx_buzon_usuario, cdmx_buzon_password});
        await loadCdmxBuzonCredenciales();
        renderViewBody();
      }catch(err){ alert('No se pudo guardar: ' + err.message); }
      finally{ saveCdmxBuzonCredencialesBtn.disabled = false; }
    });
  }
  const borrarCdmxBuzonCredencialesBtn = document.getElementById('borrarCdmxBuzonCredencialesBtn');
  if(borrarCdmxBuzonCredencialesBtn){
    borrarCdmxBuzonCredencialesBtn.addEventListener('click', async ()=>{
      if(!confirm('¿Quitar tu cuenta guardada del Buzón Electrónico Laboral? El robot dejará de revisar tu buzón hasta que la vuelvas a capturar.')) return;
      try{
        await api('POST', 'cdmx_buzon_credenciales_set.php', {borrar: true});
        await loadCdmxBuzonCredenciales();
        renderViewBody();
      }catch(err){ alert('No se pudo quitar: ' + err.message); }
    });
  }
}

// ---------------------------------------------------------------
// Modal de expediente (uso interno)
// ---------------------------------------------------------------
async function openModal(k, tab){
  detenerCamara();
  limpiarFotosCapturadas();
  CROP_PENDING = null;
  ARCHIVO_CROP_QUEUE = [];
  ACTIVE_CASE = k; MODAL_TAB = tab || "resumen";
  if(MODAL_TAB === 'documentos') await loadDocumentos(k.id);
  if(MODAL_TAB === 'resumen' && !(INFORME_EJECUTIVO_STATE[k.id]||{}).cargando) cargarInformeEjecutivo(k.id, false);
  renderModal();
  document.getElementById('modalOverlay').classList.add('show');
}
// Pide (o regenera) el informe ejecutivo con IA de un expediente. El backend
// cachea el resultado y solo vuelve a llamar a la IA si el expediente cambió
// desde la última vez -- por eso es seguro llamar esto sin forzar cada vez
// que se abre la pestaña "Informe del juicio" (confirmado real, 10 nov 2026:
// antes los 2 lugares que llamaban a esta función solo lo hacían si
// `!k.resumen_ejecutivo`, así que un informe generado una sola vez se
// quedaba congelado para siempre -- el chequeo de "¿cambió el expediente?"
// del backend nunca llegaba a correr de nuevo). Si ya había un resumen
// mostrado, la revisión es silenciosa (no se tapa el texto con el
// indicador de carga) -- solo se ve el "cargando" cuando no hay nada
// todavía o cuando se fuerza a mano con el botón "Actualizar".
async function cargarInformeEjecutivo(caseId, forzar){
  const yaHabiaResumen = !!(findCase(caseId) || {}).resumen_ejecutivo;
  if(!yaHabiaResumen || forzar){
    INFORME_EJECUTIVO_STATE[caseId] = {cargando:true, error:null};
    if(ACTIVE_CASE && ACTIVE_CASE.id===caseId && MODAL_TAB==='resumen') renderModal();
  }
  try{
    const r = await api('POST', 'expediente_resumen_ejecutivo.php', {id: caseId, forzar: !!forzar});
    const kc = findCase(caseId);
    if(kc){ kc.resumen_ejecutivo = r.resumen; kc.accion_sugerida_ia = r.accion; kc.urgencia_ia = r.urgencia; kc.resumen_ejecutivo_generado_en = r.generado_en; }
    if(ACTIVE_CASE && ACTIVE_CASE.id===caseId){ ACTIVE_CASE.resumen_ejecutivo = r.resumen; ACTIVE_CASE.accion_sugerida_ia = r.accion; ACTIVE_CASE.urgencia_ia = r.urgencia; ACTIVE_CASE.resumen_ejecutivo_generado_en = r.generado_en; }
    INFORME_EJECUTIVO_STATE[caseId] = {cargando:false, error: r.aviso || null};
  }catch(err){
    INFORME_EJECUTIVO_STATE[caseId] = {cargando:false, error: 'No se pudo generar el informe: ' + err.message};
  }
  if(ACTIVE_CASE && ACTIVE_CASE.id===caseId && MODAL_TAB==='resumen') renderModal();
}

// Actualiza de un jalón el informe ejecutivo (y con él, la próxima acción +
// urgencia) de todos los expedientes activos visibles para el usuario --
// para cuando se agrega un dato nuevo al informe (como la próxima acción) y
// hace falta que los ya generados antes lo traigan también, sin tener que
// abrir expediente por expediente. Uno a la vez (no en paralelo) para no
// saturar la API de la IA ni el servidor.
async function actualizarTodosLosInformes(){
  const casos = visibleCases().filter(k=>!estaConcluido(k));
  if(!casos.length) return;
  SEGUIMIENTO_IA_BULK = {actual:0, total:casos.length};
  renderViewBody();
  for(const k of casos){
    SEGUIMIENTO_IA_BULK.actual++;
    renderViewBody();
    await cargarInformeEjecutivo(k.id, true);
  }
  SEGUIMIENTO_IA_BULK = null;
  renderViewBody();
}

function closeModal(){
  detenerCamara();
  limpiarFotosCapturadas();
  CROP_PENDING = null;
  ARCHIVO_CROP_QUEUE = [];
  document.getElementById('modalOverlay').classList.remove('show');
  document.getElementById('modalOverlay').innerHTML = "";
}

function renderModal(){
  const k = ACTIVE_CASE;
  const p = computePrescripcion(k);
  const meta = getMeta(k.id);
  const overlay = document.getElementById('modalOverlay');
  overlay.innerHTML = `
  <div class="modal">
    <div class="modal-head">
      <button class="close" id="modalClose">&times;</button>
      <h2>${escapeHTML(k.actor)}</h2>
      <div class="sub">vs ${escapeHTML(k.demandado||'—')} &middot; Exp. ${escapeHTML(k.exp||'—')}</div>
    </div>
    <div class="modal-tabs">
      <button data-t="resumen" class="${MODAL_TAB==='resumen'?'active':''}">Informe del juicio</button>
      <button data-t="editar" class="${MODAL_TAB==='editar'?'active':''}">Editar datos</button>
      <button data-t="documentos" class="${MODAL_TAB==='documentos'?'active':''}">Documentos</button>
      <button data-t="etapas" class="${MODAL_TAB==='etapas'?'active':''}">Etapas del juicio</button>
      <button data-t="prescripcion" class="${MODAL_TAB==='prescripcion'?'active':''}">Prescripción</button>
      <button data-t="calculo" class="${MODAL_TAB==='calculo'?'active':''}">Cálculo de liquidación</button>
      ${tieneConvenio(k) ? `<button data-t="cobros" class="${MODAL_TAB==='cobros'?'active':''}">Cobros</button>` : ""}
      <button data-t="amparo" class="${MODAL_TAB==='amparo'?'active':''}">Amparo</button>
      ${caseStage(k)==='juicio' ? `<button data-t="boletin" class="${MODAL_TAB==='boletin'?'active':''}">Boletín ${avisosDeExpediente(k.id).filter(a=>a.estado==='nuevo').length>0?`<span class="nav-badge">${avisosDeExpediente(k.id).filter(a=>a.estado==='nuevo').length}</span>`:""}</button>` : ""}
      <button data-t="pendientes" class="${MODAL_TAB==='pendientes'?'active':''}">Pendientes</button>
      <button data-t="demanda" class="${MODAL_TAB==='demanda'?'active':''}">Generar escrito</button>
      <button data-t="hechos" class="${MODAL_TAB==='hechos'?'active':''}">Hechos del despido</button>
      <button data-t="interno" class="${MODAL_TAB==='interno'?'active':''}">Gestión interna</button>
      ${CURRENT_USER.role==='Administrador' ? `<button data-t="historial" class="${MODAL_TAB==='historial'?'active':''}">Historial de cambios</button>` : ""}
    </div>
    <div class="modal-body" id="modalBody">${modalTabContent(k,p,meta)}</div>
  </div>`;
  document.getElementById('modalClose').addEventListener('click', closeModal);
  overlay.addEventListener('click', (e)=>{ if(e.target===overlay) closeModal(); });
  document.querySelectorAll('.modal-tabs button').forEach(b=>{
    b.addEventListener('click', async ()=>{
      if(b.dataset.t !== 'documentos'){ detenerCamara(); CROP_PENDING = null; ARCHIVO_CROP_QUEUE = []; } // no dejar la cámara prendida ni una cola de recorte a medias al salir de la pestaña
      MODAL_TAB = b.dataset.t;
      if(MODAL_TAB === 'documentos') await loadDocumentos(ACTIVE_CASE.id);
      if(MODAL_TAB === 'resumen' && !(INFORME_EJECUTIVO_STATE[ACTIVE_CASE.id]||{}).cargando) cargarInformeEjecutivo(ACTIVE_CASE.id, false);
      renderModal();
    });
  });
  bindModalTabEvents();
}

function fotosPanelHTML(){
  return `
  <div style="display:flex; gap:8px; flex-wrap:wrap; margin-bottom:10px;">
    ${FOTOS_CAPTURADAS.map((f,i)=>`
      <div style="position:relative;">
        <img src="${f.url}" style="width:70px; height:70px; object-fit:cover; border-radius:6px; border:1px solid var(--border); display:block;">
        <button data-quitar-foto="${i}" title="Quitar" style="position:absolute; top:-6px; right:-6px; width:20px; height:20px; border-radius:50%; border:none; background:var(--red); color:#fff; font-size:12px; cursor:pointer; line-height:1; padding:0;">&times;</button>
      </div>`).join("")}
  </div>
  ${FOTOS_CAPTURADAS.length ? `<button class="btn" id="generarPdfFotosBtn">Generar PDF (${FOTOS_CAPTURADAS.length} foto${FOTOS_CAPTURADAS.length>1?'s':''}) y subir al expediente</button> <span id="fotosPdfStatus" style="font-size:12px; color:var(--gray); margin-left:8px;"></span>` : ''}
  `;
}

function bindFotosPanelEvents(){
  document.querySelectorAll('[data-quitar-foto]').forEach(btn=>{
    btn.addEventListener('click', ()=>{
      const i = parseInt(btn.dataset.quitarFoto);
      URL.revokeObjectURL(FOTOS_CAPTURADAS[i].url);
      FOTOS_CAPTURADAS.splice(i,1);
      const panel = document.getElementById('fotosPanel');
      if(panel){ panel.innerHTML = fotosPanelHTML(); bindFotosPanelEvents(); }
    });
  });
  const generarPdfFotosBtn = document.getElementById('generarPdfFotosBtn');
  if(generarPdfFotosBtn){
    generarPdfFotosBtn.addEventListener('click', async ()=>{
      const status = document.getElementById('fotosPdfStatus');
      generarPdfFotosBtn.disabled = true;
      if(status) status.textContent = 'Generando PDF...';
      try{
        const imagenes = [];
        for(const f of FOTOS_CAPTURADAS){
          imagenes.push({bytes: new Uint8Array(await f.blob.arrayBuffer()), width: f.width, height: f.height});
        }
        const pdfBlob = buildPdfFromJpegs(imagenes);
        const categoria = document.getElementById('documentoCategoria').value;
        const nombre = 'fotos-' + (ACTIVE_CASE.exp || ACTIVE_CASE.id) + '-' + dateToISO(new Date()) + '.pdf';
        const pdfFile = new File([pdfBlob], nombre, {type:'application/pdf'});
        if(status) status.textContent = 'Subiendo...';
        await subirDocumento(ACTIVE_CASE.id, pdfFile, categoria);
        limpiarFotosCapturadas();
        detenerCamara();
        await loadDocumentos(ACTIVE_CASE.id);
        renderModal();
      }catch(err){
        if(status) status.textContent = 'Error: ' + err.message;
        generarPdfFotosBtn.disabled = false;
      }
    });
  }
}

function cropPanelHTML(){
  const r = CROP_PENDING.rect;
  const esArchivo = CROP_PENDING.origen === 'archivo' || CROP_PENDING.origen === 'archivo_multi';
  const restantes = ARCHIVO_CROP_QUEUE.length;
  return `
  <div class="notice" style="margin-bottom:12px;">El sistema ya intentó detectar el borde de la hoja. Arrastra las esquinas o los lados del recuadro para ajustarlo, o el recuadro completo para moverlo. Si la imagen salió de lado o al revés, gírala antes de confirmar.${esArchivo && restantes ? ' Después sigue con la siguiente imagen ('+restantes+' más en espera).' : ''}</div>
  <div id="cropStage" style="position:relative; width:${CROP_PENDING.dispW}px; max-width:100%; margin:0 auto 14px; touch-action:none;">
    <img id="cropImg" src="${CROP_PENDING.dataURL}" style="display:block; width:${CROP_PENDING.dispW}px; max-width:100%; height:auto; border-radius:4px;">
    <div id="cropRect" style="position:absolute; left:${r.x}px; top:${r.y}px; width:${r.w}px; height:${r.h}px; border:2px solid #fff; box-shadow:0 0 0 9999px rgba(0,0,0,.55); cursor:move;">
      <div class="crop-handle" data-corner="tl" style="position:absolute; left:-9px; top:-9px; width:18px; height:18px; background:#fff; border:2px solid var(--brass); border-radius:50%; cursor:nwse-resize;"></div>
      <div class="crop-handle" data-corner="tr" style="position:absolute; right:-9px; top:-9px; width:18px; height:18px; background:#fff; border:2px solid var(--brass); border-radius:50%; cursor:nesw-resize;"></div>
      <div class="crop-handle" data-corner="bl" style="position:absolute; left:-9px; bottom:-9px; width:18px; height:18px; background:#fff; border:2px solid var(--brass); border-radius:50%; cursor:nesw-resize;"></div>
      <div class="crop-handle" data-corner="br" style="position:absolute; right:-9px; bottom:-9px; width:18px; height:18px; background:#fff; border:2px solid var(--brass); border-radius:50%; cursor:nwse-resize;"></div>
    </div>
  </div>
  <div style="display:flex; gap:8px; flex-wrap:wrap; margin-bottom:10px;">
    <button class="btn secondary" id="girarIzqBtn" type="button">&#8634; Girar izquierda</button>
    <button class="btn secondary" id="girarDerBtn" type="button">&#8635; Girar derecha</button>
  </div>
  <div style="display:flex; gap:8px; flex-wrap:wrap;">
    <button class="btn" id="confirmarRecorteBtn">${CROP_PENDING.origen==='archivo' ? 'Usar este recorte y subir' : (CROP_PENDING.origen==='archivo_multi' ? 'Usar este recorte' + (restantes? ' y seguir':'') : 'Usar este recorte')}</button>
    <button class="btn secondary" id="cancelarRecorteBtn">${esArchivo ? 'Cancelar' : 'Descartar foto'}</button>
  </div>
  `;
}

function bindCropEvents(){
  const rectEl = document.getElementById('cropRect');
  if(!rectEl || !CROP_PENDING) return;
  const MIN_SIZE = 30;
  function clamp(v, lo, hi){ return Math.max(lo, Math.min(hi, v)); }
  function applyRectStyle(){
    const r = CROP_PENDING.rect;
    rectEl.style.left = r.x + 'px';
    rectEl.style.top = r.y + 'px';
    rectEl.style.width = r.w + 'px';
    rectEl.style.height = r.h + 'px';
  }
  function startDrag(e, corner){
    e.preventDefault();
    const startX = e.clientX, startY = e.clientY;
    const startRect = Object.assign({}, CROP_PENDING.rect);
    function onMove(ev){
      const dx = ev.clientX - startX, dy = ev.clientY - startY;
      let r = Object.assign({}, startRect);
      if(!corner){
        r.x = clamp(startRect.x + dx, 0, CROP_PENDING.dispW - r.w);
        r.y = clamp(startRect.y + dy, 0, CROP_PENDING.dispH - r.h);
      } else {
        if(corner.includes('l')){ const nx = clamp(startRect.x+dx, 0, startRect.x+startRect.w-MIN_SIZE); r.w = startRect.w - (nx - startRect.x); r.x = nx; }
        if(corner.includes('r')){ r.w = clamp(startRect.w+dx, MIN_SIZE, CROP_PENDING.dispW - startRect.x); }
        if(corner.includes('t')){ const ny = clamp(startRect.y+dy, 0, startRect.y+startRect.h-MIN_SIZE); r.h = startRect.h - (ny - startRect.y); r.y = ny; }
        if(corner.includes('b')){ r.h = clamp(startRect.h+dy, MIN_SIZE, CROP_PENDING.dispH - startRect.y); }
      }
      CROP_PENDING.rect = r;
      applyRectStyle();
    }
    function onUp(){
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
    }
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
  }
  rectEl.addEventListener('pointerdown', (e)=>{
    if(e.target.classList.contains('crop-handle')) return;
    startDrag(e, null);
  });
  rectEl.querySelectorAll('.crop-handle').forEach(h=>{
    h.addEventListener('pointerdown', (e)=>{ e.stopPropagation(); startDrag(e, h.dataset.corner); });
  });
  const girarIzqBtn = document.getElementById('girarIzqBtn');
  if(girarIzqBtn) girarIzqBtn.addEventListener('click', ()=> rotarCropPendiente(-90));
  const girarDerBtn = document.getElementById('girarDerBtn');
  if(girarDerBtn) girarDerBtn.addEventListener('click', ()=> rotarCropPendiente(90));
  // Si quedan más imágenes en la cola (varios archivos elegidos de una
  // vez), pasa a la siguiente en el visor de recorte; si no, listo.
  function continuarColaArchivos(){
    if(ARCHIVO_CROP_QUEUE.length){
      iniciarCropArchivo(ARCHIVO_CROP_QUEUE.shift(), true);
    } else {
      CROP_PENDING = null;
      renderModal();
    }
  }
  const confirmarRecorteBtn = document.getElementById('confirmarRecorteBtn');
  if(confirmarRecorteBtn){
    confirmarRecorteBtn.addEventListener('click', ()=>{
      const {canvas, scale, rect, origen, nombreOriginal} = CROP_PENDING;
      const sx = rect.x/scale, sy = rect.y/scale, sw = rect.w/scale, sh = rect.h/scale;
      const out = document.createElement('canvas');
      out.width = Math.max(1, Math.round(sw));
      out.height = Math.max(1, Math.round(sh));
      out.getContext('2d').drawImage(canvas, sx, sy, sw, sh, 0, 0, out.width, out.height);
      out.toBlob(blob=>{
        if(!blob){ continuarColaArchivos(); return; }
        // Una sola imagen elegida del disco se sube de inmediato, ya
        // recortada; varias imágenes elegidas juntas (o fotos de cámara)
        // se van juntando en FOTOS_CAPTURADAS para armar un solo PDF,
        // bien acomodado, al terminar.
        if(origen === 'archivo'){
          const categoria = document.getElementById('documentoCategoria').value;
          const nombre = (nombreOriginal || 'documento').replace(/\.[^.]+$/, '') + '.jpg';
          const croppedFile = new File([blob], nombre, {type:'image/jpeg'});
          CROP_PENDING = null;
          renderModal();
          const status = document.getElementById('documentoStatus');
          if(status) status.textContent = 'Subiendo...';
          subirDocumento(ACTIVE_CASE.id, croppedFile, categoria)
            .then(()=> loadDocumentos(ACTIVE_CASE.id))
            .then(()=> renderModal())
            .catch(err=>{ alert('No se pudo subir el documento: ' + err.message); });
        } else {
          FOTOS_CAPTURADAS.push({blob, url: URL.createObjectURL(blob), width: out.width, height: out.height});
          continuarColaArchivos();
        }
      }, 'image/jpeg', 0.85);
    });
  }
  const cancelarRecorteBtn = document.getElementById('cancelarRecorteBtn');
  if(cancelarRecorteBtn){
    cancelarRecorteBtn.addEventListener('click', ()=>{
      // Si es una de varias imágenes en cola, "Cancelar" solo descarta
      // ésta y sigue con la siguiente; no cancela todo el lote.
      if(CROP_PENDING && CROP_PENDING.origen === 'archivo_multi'){ continuarColaArchivos(); return; }
      CROP_PENDING = null;
      renderModal();
    });
  }
}

function modalTabContent(k,p,meta){
  if(MODAL_TAB==='resumen'){
    const etapaAct = etapaActualInfo(k);
    const diasEnEtapa = etapaAct.fecha ? daysBetween(parseDate(etapaAct.fecha), new Date()) : null;
    const est = estancadoInfo(k);
    const det = juicioDetenido(k);
    const pAlerta = isPrescripcionRelevant(k) ? computePrescripcion(k) : null;
    const liqResumen = computeLiquidacion(k);
    const infEstado = INFORME_EJECUTIVO_STATE[k.id] || {cargando:false, error:null};
    return `
    <div class="legal-box" style="margin-bottom:16px;">
      <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:10px; margin-bottom:6px;">
        <div style="font-size:11px; text-transform:uppercase; letter-spacing:.06em; color:var(--brass);">Informe ejecutivo &middot; generado con IA</div>
        ${!infEstado.cargando ? `<button class="btn secondary" id="actualizarInformeBtn" style="padding:4px 10px; font-size:11px; flex-shrink:0;">${k.resumen_ejecutivo ? 'Actualizar' : 'Generar'}</button>` : ''}
      </div>
      ${infEstado.cargando
        ? `<div class="loading-dots" style="margin:6px 0 2px;"><span></span><span></span><span></span></div>`
        : (k.resumen_ejecutivo
            ? `<div style="font-size:13.5px; color:var(--ink); white-space:pre-wrap; line-height:1.5;">${escapeHTML(k.resumen_ejecutivo)}</div>
               ${k.accion_sugerida_ia ? `<div style="margin-top:10px; padding-top:10px; border-top:1px dashed var(--border); display:flex; align-items:center; gap:8px;">${urgenciaBadgeHTML(k.urgencia_ia)}<span style="font-size:12.5px; color:var(--ink);"><strong>Próxima acción:</strong> ${escapeHTML(k.accion_sugerida_ia)}</span></div>` : ''}
               <div style="font-size:11px; color:var(--gray); margin-top:8px;">Generado el ${new Date(k.resumen_ejecutivo_generado_en).toLocaleString('es-MX', {day:'2-digit', month:'short', year:'numeric', hour:'2-digit', minute:'2-digit'})}</div>`
            : `<div class="empty" style="margin:2px 0;">Aún no se ha generado un informe ejecutivo de este asunto.</div>`)}
      ${infEstado.error ? `<div style="font-size:11.5px; color:var(--red); margin-top:6px;">${escapeHTML(infEstado.error)}</div>` : ''}
    </div>
    <div class="legal-box" style="margin-bottom:16px;">
      <div style="font-size:11px; text-transform:uppercase; letter-spacing:.06em; color:var(--brass); margin-bottom:4px;">Situación actual del asunto</div>
      <div style="font-family:var(--serif); font-size:17px; font-weight:700; color:var(--ink); margin-bottom:4px;">${escapeHTML(etapaAct.label)}</div>
      <div style="font-size:12.5px; color:#3c4a63;">
        ${etapaAct.fecha ? `Desde el <strong>${fmtDate(etapaAct.fecha)}</strong> (${diasEnEtapa} día(s))` : 'Fecha no determinada aún'}
        &middot; ${escapeHTML(etapaAct.fundamento)} &middot; <span style="color:var(--gray);">fuente: ${escapeHTML(etapaAct.origen)}</span>
      </div>
      ${estaConcluido(k) ? `<div style="margin-top:8px;"><span class="badge closed">Asunto concluido</span></div>` : `<div style="margin-top:8px;"><span class="badge ok">Asunto activo</span></div>`}
    </div>
    ${(()=>{ const aud = proximaAudiencia(k); return aud ? `<div class="legal-box" style="border-left-color:#3c5a86; margin-bottom:14px;"><strong>&#128197; Audiencia agendada:</strong> ${escapeHTML(aud.label)} — ${fmtDate(aud.fecha)}. Esto también le aparece a tu cliente en su portal.</div>` : ''; })()}
    ${(()=>{ const pago = proximoPago(k); return pago ? `<div class="legal-box" style="border-left-color:var(--green); margin-bottom:14px;"><strong>&#128176; Pago programado:</strong> ${fmtDate(pago.fecha)}${pago.hora? ' a las '+pago.hora+' hrs':''}${pago.monto!=null? ' — '+fmtMoney(pago.monto) : ' — monto sin capturar'}. Esto también le aparece a tu cliente en su portal.</div>` : ''; })()}
    ${det ? `<div class="legal-box" style="border-left-color:var(--amber); margin-bottom:14px;"><strong>&#9888; Sin movimiento en ${det.dias} días.</strong> Última actividad registrada el ${fmtDate(det.ultima)}. Vale la pena revisar en qué quedó este asunto y darle seguimiento.</div>` : ''}
    ${est ? `<div class="legal-box" style="border-left-color:var(--red); margin-bottom:14px;"><strong>&#9888; Posible atraso.</strong> Se esperaba "${escapeHTML(est.siguiente)}" desde el ${fmtDate(dateToISO(est.expected))} (${est.diasAtraso} día(s) de atraso) y no se ha registrado.</div>` : ''}
    ${pAlerta ? `<div class="legal-box" style="border-left-color:${pAlerta.daysLeft<=10?'var(--red)':'var(--amber)'}; margin-bottom:14px;"><strong>Prescripción (${pAlerta.plazo.articulo}):</strong> vence el ${fmtDate(dateToISO(pAlerta.deadline))} — ${pAlerta.daysLeft} día(s) restantes.</div>` : ''}
    <div class="divider"></div>
    <div class="grid2">
      <div class="field"><label>Puesto</label><div class="v">${escapeHTML(k.puesto||'—')}</div></div>
      <div class="field"><label>Socio asignado</label><div class="v">${escapeHTML(assignedLawyer(k))}</div></div>
      <div class="field"><label>Estatus (importado)</label><div class="v">${escapeHTML(k.status||'—')}</div></div>
      <div class="field"><label>Tribunal</label><div class="v">${escapeHTML(k.tribunal || k.junta || k.instancia || '—')}</div></div>
      <div class="field"><label>Fecha de ingreso</label><div class="v">${fmtDate(k.fecha_ingreso)}</div></div>
      <div class="field"><label>Fecha de baja</label><div class="v">${fmtDate(k.fecha_baja)}</div></div>
      <div class="field"><label>Antigüedad</label><div class="v">${liqResumen? liqResumen.aniosDec.toFixed(2)+' años':'—'}</div></div>
      <div class="field"><label>Salario diario</label><div class="v">${fmtMoney(k.salario_diario)}</div></div>
      <div class="field"><label>Teléfono</label><div class="v">${escapeHTML(k.telefono||'—')}</div></div>
      <div class="field"><label>Correo</label><div class="v">${escapeHTML(k.correo||'—')}</div></div>
    </div>
    <div class="divider"></div>
    <div class="field"><label>Última actuación / nota (importada de la base original)</label><div class="v">${escapeHTML(k.ultima_nota||'—')}</div></div>
    <div class="divider"></div>
    <div style="font-family:var(--serif); font-size:15px; font-weight:700; margin-bottom:10px; color:var(--ink);">Bitácora de notas del despacho</div>
    <div id="notasBitacoraList">
      ${meta.notas_bitacora.length ? [...meta.notas_bitacora].reverse().map(n=>`
        <div style="border-left:3px solid var(--brass); background:var(--parchment); border-radius:0 8px 8px 0; padding:10px 14px; margin-bottom:8px;">
          <div style="font-size:11px; color:var(--gray); margin-bottom:3px;">${new Date(n.fecha).toLocaleString('es-MX', {day:'2-digit', month:'short', year:'numeric', hour:'2-digit', minute:'2-digit'})} &middot; ${escapeHTML(n.usuario)}</div>
          <div style="font-size:13px; color:var(--ink); white-space:pre-wrap;">${escapeHTML(n.texto)}</div>
        </div>`).join("") : '<div class="empty">Sin notas registradas todavía.</div>'}
    </div>
    <div style="margin-top:10px;">
      <textarea id="nuevaNotaTexto" placeholder="Agregar una nueva nota de seguimiento..." style="width:100%; min-height:70px; border:1px solid var(--border); border-radius:8px; padding:9px 11px; font-size:13px; font-family:var(--sans); background:var(--parchment);"></textarea>
      ${dictadoBotonHTML('nuevaNotaTexto')}
      <button class="btn" id="agregarNotaBtn" style="margin-top:8px;">+ Agregar nota (con fecha automática)</button>
    </div>
  `;
  }
  if(MODAL_TAB==='prescripcion'){
    if(!p) return `<div class="empty">No hay fecha de baja registrada; no es posible calcular el plazo.</div>`;
    const tieneConstancia = !!k.fecha_constancia;
    const enConciliacion = !!(k.fecha_inicio_conciliacion && !k.fecha_constancia);
    return `
    <div class="legal-box" style="margin-bottom:16px; display:flex; align-items:center; gap:10px;">
      <span style="font-size:18px;">${tieneConstancia? '&#9989;' : (enConciliacion? '&#8987;' : '&#10067;')}</span>
      <div>
        <strong>Constancia de no conciliación: ${tieneConstancia? ('Sí, recibida el ' + fmtDate(k.fecha_constancia)) : (enConciliacion? 'Aún no — conciliación en trámite desde el ' + fmtDate(k.fecha_inicio_conciliacion) : 'No registrada')}</strong>
        ${tieneConstancia? `<div style="margin-top:3px;">A partir de esta fecha se reanuda el plazo para presentar la demanda. Término límite: <strong>${fmtDate(dateToISO(p.deadline))}</strong> (${p.daysLeft} día(s) desde hoy).</div>` : ''}
      </div>
    </div>
    <div class="grid2">
      <div class="field"><label>Fecha de separación</label><div class="v">${fmtDate(k.fecha_baja)}</div></div>
      <div class="field"><label>Inicio del cómputo</label><div class="v">${fmtDate(dateToISO(p.start))}</div></div>
      <div class="field"><label>Días de suspensión (conciliación)</label><div class="v">${p.suspensionDays} día(s) ${p.enConciliacion? '— en curso, aún sin constancia':''}</div></div>
      <div class="field"><label>Fecha límite calculada</label><div class="v" style="font-weight:700; color:${p.daysLeft<=10?'var(--red)':p.daysLeft<=30?'var(--amber)':'var(--green)'}">${fmtDate(dateToISO(p.deadline))}</div></div>
      <div class="field"><label>Días restantes hoy</label><div class="v">${p.daysLeft} día(s)</div></div>
      <div class="field"><label>Ajuste por fin de semana</label><div class="v">${p.adjustedForWeekend? 'Sí, se recorrió al siguiente día hábil':'No aplicó'}</div></div>
    </div>
    <div class="legal-box">Cómputo con base en el Art. 518 de la Ley Federal del Trabajo: 60 días naturales contados uno por uno a partir del día siguiente a la separación, suspendiéndose durante el procedimiento de conciliación (desde la solicitud hasta la constancia de no conciliación, ambos días inclusive) y reanudándose al día siguiente de ésta. Verifique el calendario oficial de días inhábiles del Tribunal o Centro de Conciliación correspondiente antes de tomar decisiones procesales.</div>
    `;
  }
  if(MODAL_TAB==='calculo'){
    const liq = computeLiquidacion(k);
    if(!liq){
      return `<div class="empty">Falta fecha de ingreso, fecha de baja o salario diario para poder calcular la liquidación. Captúralos en "Editar datos".</div>`;
    }
    const sc = computeSalariosCaidos(k);
    const totalGeneral90 = liq.total90 + (sc? sc.total : 0);
    return `
    <div class="notice" style="margin-bottom:14px;">Este cálculo está pensado para imprimirse y presentarse como propuesta ante el Centro de Conciliación o el Tribunal — por eso no incluye honorarios del despacho, solo las prestaciones que corresponden a la parte actora. Los montos se calculan automáticamente a partir de fecha de ingreso, fecha de baja, salario y el salario mínimo vigente (ver "Equipo" para actualizarlo cada año).</div>
    <div class="grid2" style="margin-bottom:6px;">
      <div class="field"><label>Salario mensual</label><div class="v">${fmtMoney(k.salario_mensual)}</div></div>
      <div class="field"><label>Salario diario integrado</label><div class="v">${liq.sdiReal? fmtMoney(liq.sdiUsado) : fmtMoney(liq.sdiUsado)+' (sin integrado capturado; se usó el salario diario)'}</div></div>
    </div>

    <div class="csection">Indemnización constitucional — Art. 48 y 50 LFT</div>
    ${!liq.sdiReal ? `<div class="notice" style="border-left:3px solid var(--amber); background:var(--amber-bg);">No hay "salario diario integrado" capturado — este cálculo usa el salario diario simple (${fmtMoney(k.salario_diario)}) como aproximación. Captúralo en "Editar datos" para un resultado más exacto.</div>` : ''}
    ${liq.sdiSospechoso ? `<div class="notice" style="border-left:3px solid var(--red); background:var(--red-bg); color:var(--red);"><strong>&#9888; El "salario diario integrado" capturado (${fmtMoney(k.sdi)}) es muy distinto al salario diario (${fmtMoney(k.salario_diario)})</strong> — parece un dato mal capturado, así que este cálculo usó el salario diario simple en su lugar. Verifícalo en "Editar datos".</div>` : ''}
    ${conceptoRow('Indemnización constitucional (90 días — 3 meses de salario)', 'Art. 48 y 50, fracc. II, LFT', liq.indemnizacion90)}

    ${liq.diasDevengados > 0 ? `
    <div class="csection">Salarios devengados pendientes de pago</div>
    ${liq.devengadosPosibleprescripcion ? `<div class="notice" style="border-left:3px solid var(--amber); background:var(--amber-bg);">Parte de estos salarios devengados podría estar prescrita: el Art. 516 LFT solo permite reclamar el último año.</div>` : ''}
    ${conceptoRow('Salarios devengados pendientes (' + liq.diasDevengados + ' día(s))', 'Art. 82 LFT', liq.salariosDevengadosMonto)}
    ` : ''}

    <div class="csection">Prestaciones proporcionales</div>
    ${conceptoRow('Prima de antigüedad (12 días × ' + liq.aniosDec.toFixed(2) + ' años' + (liq.primaTopada? ', topada a 2× salario mínimo = '+fmtMoney(liq.topePrima):'') + ')', 'Art. 162 LFT', liq.primaAntiguedad)}
    ${liq.vacAntExcedePrescripcion ? `<div class="notice" style="border-left:3px solid var(--amber); background:var(--amber-bg);">Se reclaman ${liq.vacAntPedidos} días de vacaciones de periodos anteriores, pero solo ${liq.vacNoPrescrito.tot} no están prescritos (Art. 516 LFT, criterio SCJN 2a./J. 1/97) — se calculan ${liq.vacNoPrescrito.tot}.</div>` : ''}
    ${conceptoRow('Vacaciones (' + liq.vacacionesDiasProp.toFixed(2) + ' días del periodo en curso' + (liq.vacAntDias>0? ' + '+liq.vacAntDias+' de periodos anteriores':'') + ')', 'Art. 76-79 LFT' + (liq.vacAntDias>0? ' y 516 (criterio SCJN 2a./J. 1/97)':''), liq.vacacionesMonto)}
    <div class="hint" style="font-size:11px; color:var(--gray); margin:-6px 0 10px;">Máximo de días de periodos anteriores que aún no prescriben: <strong>${liq.vacNoPrescrito.tot}</strong>${liq.vacNoPrescrito.per.length? ' (año(s) '+liq.vacNoPrescrito.per.join(', ')+')' : ''}. Captura cuántos reclama en "Editar datos" si aplica.</div>
    ${conceptoRow('Prima vacacional (' + liq.primaVacacionalPct + '% sobre vacaciones' + (liq.primaVacacionalPct>25? ' — pactada por contrato':'') + ')', 'Art. 80 LFT', liq.primaVacacionalMonto)}
    ${conceptoRow('Aguinaldo proporcional (' + liq.aguinaldoDias.toFixed(2) + ' días' + (liq.aguinaldoDiasBase!==15? ', '+liq.aguinaldoDiasBase+' días pactados':'') + ')', 'Art. 87 LFT', liq.aguinaldoMonto)}

    <div class="csection">Prestaciones adicionales (manual)</div>
    <div class="notice" style="margin-bottom:10px;">Agrega aquí cualquier prestación pactada que no forme parte del cálculo estándar de ley (por ejemplo, fondo de ahorro). Se suma al total del cálculo y aparece en el PDF.</div>
    <div id="prestacionesList">
      ${meta.prestaciones_extra.map((pr,i)=>`
        <div style="display:grid; grid-template-columns:2fr 1fr auto; gap:10px; align-items:end; margin-bottom:8px;" data-prestacion-row="${i}">
          <div class="field" style="margin:0;"><label>Concepto</label><input type="text" class="prestacion-concepto" value="${escapeHTML(pr.concepto||'')}" placeholder="Ej. Fondo de ahorro"></div>
          <div class="field" style="margin:0;"><label>Monto</label><input type="text" class="prestacion-monto" value="${escapeHTML(pr.monto!=null?String(pr.monto):'')}" placeholder="$"></div>
          <button class="btn secondary" data-remove-prestacion="${i}" style="padding:8px 10px; font-size:11px;">Quitar</button>
        </div>`).join("")}
    </div>
    <button class="btn secondary" id="addPrestacionBtn" style="margin-bottom:6px;">+ Agregar prestación</button>
    <div style="margin-bottom:14px;"><button class="btn" id="savePrestacionesBtn">Guardar prestaciones adicionales</button> <span id="prestacionesStatus" style="font-size:12px; color:var(--gray); margin-left:8px;"></span></div>
    ${liq.prestacionesExtraTotal>0 ? conceptoRow('Total prestaciones adicionales', 'Capturado manualmente', liq.prestacionesExtraTotal) : ''}

    ${sc ? `
    <div class="csection">Salarios caídos e intereses — Art. 48 LFT (demanda ya presentada)</div>
    <div class="legal-box" style="margin-bottom:14px;">Si no se acredita la causa del despido, se pagan los salarios vencidos desde el día siguiente al despido hasta por un tope de 12 meses. Si al cumplirse ese plazo el juicio sigue sin concluir, se generan además intereses del 2% mensual capitalizable sobre el importe de 15 meses de salario.</div>
    ${conceptoRow('Salarios caídos (' + sc.diasCaidos + ' días desde el despido' + (sc.excedioTope?', tope de 12 meses alcanzado':'') + ')', 'Art. 48 LFT, párr. 2', sc.salariosCaidos)}
    ${sc.excedioTope ? conceptoRow('Intereses (2% mensual capitalizable, ' + sc.mesesIntereses + ' mes(es) sobre 15 meses de salario)', 'Art. 48 LFT, párr. 3', sc.intereses) : `<div class="field" style="margin-top:6px;"><label>Intereses</label><div class="v">No aplican todavía (no se ha superado el tope de 12 meses; vence el ${fmtDate(dateToISO(sc.capDate))})</div></div>`}
    ${conceptoRow('Total salarios caídos + intereses', 'Art. 48 LFT', sc.total, true)}
    <div class="notice">Intereses calculados como interés simple (2% mensual sobre el importe de 15 meses de salario, sin interés sobre interés), que se suma al momento del pago. Criterio del despacho.</div>
    ` : ''}

    <div class="divider"></div>
    <div style="background:var(--ink); border-radius:10px; padding:18px 22px;">
      <div style="font-size:11px; text-transform:uppercase; letter-spacing:.06em; color:var(--brass-light);">Total del cálculo${sc?' (incluye salarios caídos + intereses)':''}</div>
      <div style="font-family:var(--serif); font-size:22px; font-weight:700; color:#fff;">${fmtMoney(totalGeneral90)}</div>
    </div>
    <div style="margin-top:16px;"><button class="btn secondary" id="exportarCalculoBtn">Extraer cálculo (PDF con desglose)</button></div>
    `;
  }
  if(MODAL_TAB==='cobros'){
    const monto = montoConvenio(k);
    let pagos = meta.pagos;
    if(!pagos || !pagos.length){
      const fechas = extractFechasMencionadas(k.ultima_nota);
      pagos = fechas.length ? fechas.map(f=>({fecha:f, monto:'', cobrado:false, fecha_cobro:''})) : [{fecha:'', monto:'', cobrado:false, fecha_cobro:''}];
    }
    return `
    <div class="field" style="margin-bottom:14px;"><label>Monto total del convenio (detectado en la nota)</label><div class="v" style="font-size:16px; font-weight:700;">${fmtMoney(monto)}</div></div>
    <div class="notice" style="margin-bottom:14px;">Nota original: "${escapeHTML(k.ultima_nota||'')}". Si el convenio tiene varias parcialidades, indique el monto exacto de cada una. La "fecha de cobro real" es la que alimenta el resumen de ingresos por periodo — captúrala cuando confirmes que el dinero ya llegó.</div>
    <div id="pagosList">
      ${pagos.map((p,i)=>`
        <div style="border:1px solid var(--border); border-radius:8px; padding:12px; margin-bottom:8px;" data-pago-row="${i}">
          <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(130px, 1fr)); gap:10px;">
            <div class="field"><label>Fecha de pago programada</label><input type="date" class="pago-fecha" value="${p.fecha||''}"></div>
            <div class="field"><label>Hora (opcional)</label><input type="time" class="pago-hora" value="${horaCorta(p.hora)}"></div>
            <div class="field"><label>Monto (opcional)</label><input type="text" class="pago-monto" value="${escapeHTML(p.monto||'')}" placeholder="$"></div>
          </div>
          <div style="display:flex; align-items:center; gap:14px; margin-top:8px; flex-wrap:wrap;">
            <label style="display:flex; align-items:center; gap:6px; font-size:12.5px;"><input type="checkbox" class="pago-cobrado" ${p.cobrado?'checked':''}> Cobrado</label>
            <div class="field" style="margin:0;"><label>Fecha de cobro real</label><input type="date" class="pago-fecha-cobro" value="${p.fecha_cobro||''}"></div>
            <button class="btn secondary" data-remove-pago="${i}" style="padding:5px 10px; font-size:11px; margin-left:auto;">Quitar</button>
          </div>
        </div>`).join("")}
    </div>
    <button class="btn secondary" id="addPagoBtn" style="margin-top:6px;">+ Agregar fecha de pago</button>
    <div style="margin-top:18px;"><button class="btn" id="savePagosBtn">Guardar cobros</button></div>
    `;
  }
  if(MODAL_TAB==='amparo'){
    const a = computeAmparoDeadline(meta);
    return `
    <label style="display:flex; align-items:center; gap:8px; margin-bottom:14px; font-size:13px; color:var(--ink);">
      <input type="checkbox" id="amparoActivo" ${meta.amparo_activo?'checked':''}> Este asunto tiene o podría requerir amparo directo
    </label>
    <div class="grid2">
      <div class="field"><label>Fecha de notificación del laudo/sentencia</label><input type="date" id="amparoFecha" value="${meta.amparo_fecha_notif||''}"></div>
      <div class="field"><label>Vencimiento calculado (15 días hábiles)</label>
        <div class="v" style="font-weight:700; color:${a && a.daysLeft<=5? 'var(--red)': a? 'var(--ink)':'var(--gray)'}">${a? fmtDate(dateToISO(a.deadline)) + ' ('+a.daysLeft+' d.)' : '—'}</div>
      </div>
    </div>
    <div style="margin-top:16px; font-family:var(--serif); font-weight:700; font-size:14px; color:var(--ink);">Instancias (amparo, recursos y SCJN)</div>
    <div style="font-size:12px; color:var(--gray); margin:4px 0 10px;">Hasta ${AMPARO_INSTANCIAS_MAX}: amparo directo, adhesivo, revisión, queja, reclamación y hasta la Suprema Corte. El robot Federal vigila todos los números (los de la SCJN no están en ese portal, solo se guardan).</div>
    ${(()=>{ const ins = amparoInstanciasDeMeta(meta); return Array.from({length: AMPARO_INSTANCIAS_MAX}, (_,n)=> amparoInstanciaRenglonHTML(ins[n], n)).join(''); })()}
    <div class="legal-box">Art. 17, párrafo primero, de la Ley de Amparo: el plazo general para presentar la demanda de amparo directo es de 15 días, contados por días hábiles a partir del día siguiente a que surta efectos la notificación de la sentencia o laudo definitivo (Art. 22 de la Ley de Amparo). Este cálculo descarta sábados, domingos y los días inhábiles capturados en "Días inhábiles"; aun así, verifica el calendario oficial del Tribunal Colegiado de Circuito correspondiente antes de tomar decisiones procesales. El número de expediente del amparo (una vez que el Tribunal lo asigne) es lo que permite que el robot Federal también avise cuando haya movimientos ahí -- captúralo en cuanto lo tengas. Recursos (días hábiles desde el día siguiente a la fecha de notificación capturada, igual que el amparo directo): revisión y amparo directo en revisión 10 (Art. 86), queja 5 y queja contra suspensión de plano o provisional 2 (Art. 98), reclamación 3 (Art. 104), adhesivo 15 (Art. 181) e indirecto 15 (Art. 17), todos de la Ley de Amparo. Verifica siempre el plazo con el acuerdo y el calendario del órgano.</div>
    <div style="margin-top:14px;"><button class="btn" id="saveAmparoBtn">Guardar datos de amparo</button></div>
    `;
  }
  if(MODAL_TAB==='boletin'){
    const avisos = avisosDeExpediente(k.id);
    return `
    <div class="notice" style="margin-bottom:16px;">Los robots de monitoreo (Federal, CDMX y el correo de notificaciones de Edomex) revisan solos el boletín todos los días, sin necesitar que nadie resuelva nada a mano. También puedes registrar aquí a mano cualquier revisión que hagas tú mismo.</div>
    <div class="grid2" style="margin-bottom:6px;">
      <div class="field"><label>Fuente revisada</label>
        <select id="avisoFuente" style="width:100%; padding:9px 11px; border:1px solid var(--border); border-radius:8px; background:var(--parchment); font-size:13px;">
          ${Object.keys(FUENTE_BOLETIN_LABEL).map(f=>`<option value="${f}">${escapeHTML(FUENTE_BOLETIN_LABEL[f])}</option>`).join("")}
        </select>
      </div>
      <div class="field"><label>Fecha del boletín revisado</label><input type="date" id="avisoFecha" value="${dateToISO(new Date())}"></div>
    </div>
    <div class="field" style="margin-top:6px;"><label>¿Qué encontraste? (o "sin novedades" si no había nada nuevo)</label><textarea id="avisoResumen" placeholder="Ej. Se dictó auto admitiendo pruebas; próxima audiencia el..."></textarea>${dictadoBotonHTML('avisoResumen')}</div>
    <div class="field" style="margin-top:6px;"><label>Enlace de verificación (opcional)</label><input type="text" id="avisoUrl" placeholder="https://..."></div>
    <div style="margin-top:12px;"><button class="btn" id="addAvisoBtn">Registrar revisión</button></div>
    <div class="divider"></div>
    <div style="font-family:var(--serif); font-size:15px; font-weight:700; margin-bottom:10px; color:var(--ink);">Historial de revisiones (${avisos.length})</div>
    ${avisos.length ? avisos.map(a=>`
      <div class="aviso-card" style="${a.estado!=='nuevo'?'opacity:.75;':''}">
        <div class="aviso-head">
          <div>
            <div class="aviso-fuente">${escapeHTML(FUENTE_BOLETIN_LABEL[a.fuente]||a.fuente)} ${a.origen==='manual'?'&middot; revisión registrada a mano':'&middot; encontrado automáticamente'}</div>
          </div>
          <span class="badge ${a.estado==='nuevo'?'warn':a.estado==='descartado'?'closed':'ok'}">${a.estado}</span>
        </div>
        <div class="aviso-resumen">${escapeHTML(a.resumen)}</div>
        ${avisoIaHTML(a)}
        <div class="aviso-meta">${a.fecha_publicacion? 'Fecha del boletín: '+fmtDate(a.fecha_publicacion)+' &middot; ':''}${a.origen==='manual'?'Registrado por '+escapeHTML(a.creado_por_nombre||'—')+' el ':'Encontrado el '}${new Date(a.creado_en).toLocaleDateString('es-MX')}${a.url_verificacion? ` &middot; <a href="${escapeHTML(a.url_verificacion)}" target="_blank" rel="noopener">ver fuente</a>`:''}</div>
        ${a.estado==='nuevo' ? `<div class="aviso-actions">
          <button class="btn secondary" data-aviso-mark="${a.id}" data-estado="revisado" style="padding:6px 12px; font-size:11.5px;">Marcar revisado</button>
          <button class="btn secondary" data-aviso-mark="${a.id}" data-estado="descartado" style="padding:6px 12px; font-size:11.5px;">Descartar</button>
          ${a.documento_id? `<button class="btn secondary" data-aviso-borrar-doc="${a.id}" data-documento-id="${a.documento_id}" style="padding:6px 12px; font-size:11.5px; color:var(--red);">Borrar documento</button>`:''}
        </div>` : ''}
      </div>`).join("") : '<div class="empty">Sin revisiones registradas todavía.</div>'}
    `;
  }
  if(MODAL_TAB==='editar'){
    // Mostrar/ocultar por tipo de demanda (11 nov 2026, pedido explícito
    // del usuario): un campo sin `scope` es común a cualquier demanda
    // (actor, fechas, salario...) y siempre se muestra; uno con `scope`
    // (los de Rescisión Art. 51 / Prima de antigüedad) se oculta si no
    // coincide con `tipo_demanda`. Se renderizan TODOS los campos (nunca
    // se quitan del DOM) y el selector de tipo_demanda solo alterna
    // data-scope con CSS al cambiar (ver el listener en bindModalEvents())
    // -- así cambiar de tipo sin guardar primero no arriesga perder lo que
    // ya se haya escrito en otro campo visible.
    return `
    <div style="margin-bottom:14px;"><button class="btn secondary" id="llenarDatosIABtn" data-id="${k.id}">🤖 Llenar datos con IA (demanda, datos del cliente, INE, CURP, IMSS, capturas)</button>
      <div style="font-size:11.5px; color:var(--gray); margin-top:4px;">Solo llena lo que esté vacío. Si un documento dice otra cosa de lo ya guardado, te pregunta en "Preguntas al abogado".</div></div>
    <div class="notice" style="margin-bottom:14px;">Todo lo que captures aquí sobrescribe el dato importado (si lo había) y queda registrado en el Historial de cambios. Déjalo en blanco para conservar el valor original.</div>
    <div class="notice" style="margin-bottom:14px;">Elige primero el <strong>Tipo de demanda a presentar</strong> -- el resto de los campos de Rescisión Art. 51 o Prima de antigüedad solo aparecen una vez que elijas ese tipo.</div>
    <div class="grid2">
      ${EDITABLE_FIELDS.map(f=>{
        // f.scope puede ser un string (un solo tipo) o un arreglo (varios
        // tipos aplican, ej. horario/jornada sirve para Demanda normal Y
        // Rescisión Art. 51, pero no para Prima de antigüedad).
        const scopeList = Array.isArray(f.scope) ? f.scope : (f.scope ? [f.scope] : null);
        const atributoScope = scopeList ? `data-tipo-demanda-scope="${escapeHTML(scopeList.join('|'))}" style="${!scopeList.includes(k.tipo_demanda)?'display:none;':''}"` : '';
        return `
        <div class="field" ${atributoScope}>
          <label>${escapeHTML(f.label)}</label>
          ${f.type==='date' ?
            `<input type="date" class="edit-field" data-field="${f.key}" value="${k[f.key]||''}">` :
            f.type==='time' ?
            `<input type="time" class="edit-field" data-field="${f.key}" value="${(k[f.key]||'').slice(0,5)}">` :
            f.type==='tipo_asunto' ?
            tipoAsuntoFieldHTML(k.tipo_asunto!=null ? String(k.tipo_asunto) : '') :
            f.type==='select' ?
            (()=>{
              const actual = k[f.key]!=null ? String(k[f.key]) : '';
              // Las opciones pueden ser strings simples (valor === texto
              // mostrado) u objetos {value,label} cuando el valor guardado
              // debe ser corto (ej. "V") pero el texto mostrado más
              // descriptivo (ver rescision_fraccion).
              const opts = f.options.map(o => typeof o === 'string' ? {value:o, label:o} : o);
              const valores = opts.map(o=>o.value);
              // Si el valor guardado no está en la lista cerrada (dato legado), se
              // agrega como primera opción para no perderlo ni cambiarlo solo.
              const extra = actual && !valores.includes(actual) ? `<option value="${escapeHTML(actual)}" selected>${escapeHTML(actual)} (dato anterior — vuelve a elegir para estandarizar)</option>` : '';
              return `<select class="edit-field" data-field="${f.key}" style="width:100%; padding:9px 11px; border:1px solid var(--border); border-radius:8px; background:var(--parchment); font-size:13px;">
                <option value="">— Sin definir —</option>
                ${extra}
                ${opts.map(o=>`<option value="${escapeHTML(o.value)}" ${actual===o.value?'selected':''}>${escapeHTML(o.label)}</option>`).join("")}
              </select>`;
            })() :
            f.type==='tribunal' ?
            // Expedientes viejos capturados cuando todavía existía el campo
            // 'junta' por separado: si 'tribunal' está vacío, se usa 'junta'
            // como punto de partida para que no se vea en blanco un dato
            // que sí existe, solo que bajo el nombre de columna anterior.
            tribunalFieldHTML(f, (k[f.key] || (f.key==='tribunal' ? k.junta : '') || '') + '') :
            (f.key==='ultima_nota' || f.type==='textarea') ?
            `<textarea class="edit-field" id="edit-field-${f.key}" data-field="${f.key}">${escapeHTML(k[f.key]||'')}</textarea>${dictadoBotonHTML('edit-field-' + f.key)}` :
            `<input type="text" class="edit-field" data-field="${f.key}" value="${escapeHTML(k[f.key]!=null?k[f.key]:'')}">`
          }
        </div>`;
      }).join("")}
    </div>
    <div style="margin-top:18px;"><button class="btn" id="saveCamposBtn">Guardar datos del expediente</button></div>
    `;
  }
  if(MODAL_TAB==='documentos'){
    const docsJuicio = documentosDelSubtab(DOCUMENTOS_ACTIVOS, 'juicio');
    const docsAmparo = documentosDelSubtab(DOCUMENTOS_ACTIVOS, 'amparo');
    const docsSubtabActual = DOCUMENTOS_SUBTAB === 'amparo' ? docsAmparo : docsJuicio;
    // En la subpestaña Amparo el desplegable de categoría solo ofrece
    // 'acuerdo_amparo' (no tendría sentido subir ahí una "Demanda" o
    // "Pruebas" del juicio principal); en Juicio se ofrecen todas las
    // demás, igual que antes.
    const categoriasDisponibles = Object.keys(CATEGORIA_DOCUMENTO_LABEL)
      .filter(c => DOCUMENTOS_SUBTAB === 'amparo' ? c === 'acuerdo_amparo' : c !== 'acuerdo_amparo');
    return `
    <div class="doc-subtabs" style="margin-bottom:16px;">
      <button data-docsubtab="juicio" class="${DOCUMENTOS_SUBTAB==='juicio'?'active':''}">Juicio principal ${docsJuicio.length ? `<span class="nav-badge">${docsJuicio.length}</span>` : ""}</button>
      <button data-docsubtab="amparo" class="${DOCUMENTOS_SUBTAB==='amparo'?'active':''}">Amparo ${docsAmparo.length ? `<span class="nav-badge">${docsAmparo.length}</span>` : ""}</button>
    </div>
    <div class="notice" style="margin-bottom:16px;">Sube aquí los documentos de este asunto (demanda, contestación, pruebas, actas de audiencia...). Formatos permitidos: PDF, Word, Excel e imágenes (JPG/PNG), hasta 20 MB por archivo. Si eliges una o varias imágenes, cada una se abre primero en un visor donde puedes ajustar el recuadro a las orillas del documento y girarla si salió de lado o al revés; si eliges varias juntas, al terminar se arman en un solo PDF, ya recortadas y acomodadas en orden.</div>
    <div class="grid2" style="margin-bottom:6px;">
      <div class="field"><label>Categoría</label>
        <select id="documentoCategoria" style="width:100%; padding:9px 11px; border:1px solid var(--border); border-radius:8px; background:var(--parchment); font-size:13px;">
          ${categoriasDisponibles.map(c=>`<option value="${c}">${escapeHTML(CATEGORIA_DOCUMENTO_LABEL[c])}</option>`).join("")}
        </select>
      </div>
      <div class="field"><label>Archivo (puedes elegir varias imágenes a la vez)</label><input type="file" id="documentoArchivo" accept=".pdf,.jpg,.jpeg,.png,.doc,.docx,.xls,.xlsx" multiple></div>
    </div>
    <div style="margin-top:8px;"><button class="btn" id="subirDocumentoBtn">Subir documento</button> <span id="documentoStatus" style="font-size:12px; color:var(--gray); margin-left:8px;"></span></div>
    <div class="divider"></div>
    <div style="font-family:var(--serif); font-size:15px; font-weight:700; margin-bottom:10px; color:var(--ink);">Tomar fotos con la cámara</div>
    <div class="notice" style="margin-bottom:12px;">Toma todas las fotos que necesites (actas, pruebas, identificaciones...); al terminar se arma un solo PDF y se sube automáticamente al expediente, usando la categoría elegida arriba.</div>
    ${CROP_PENDING ? cropPanelHTML() : `
    <div style="margin-bottom:10px;">
      <video id="camaraVideo" autoplay playsinline muted style="width:100%; max-width:380px; border-radius:8px; background:#000; display:${CAMARA_STREAM ? 'block' : 'none'};"></video>
    </div>
    <div style="display:flex; gap:8px; flex-wrap:wrap; margin-bottom:12px;">
      <button class="btn secondary" id="abrirCamaraBtn" style="${CAMARA_STREAM ? 'display:none;' : ''}">📷 Abrir cámara</button>
      <button class="btn" id="capturarFotoBtn" style="${CAMARA_STREAM ? '' : 'display:none;'}">Tomar foto</button>
      <button class="btn secondary" id="cerrarCamaraBtn" style="${CAMARA_STREAM ? '' : 'display:none;'}">Cerrar cámara</button>
    </div>
    `}
    <div id="fotosPanel">${fotosPanelHTML()}</div>
    <div class="divider"></div>
    <div style="font-family:var(--serif); font-size:15px; font-weight:700; margin-bottom:10px; color:var(--ink);">Documentos subidos (${docsSubtabActual.length})</div>
    ${docsSubtabActual.length ? `<table><thead><tr><th>Archivo</th><th>Categoría</th><th>Tamaño</th><th>Subido por</th><th>Fecha</th><th></th></tr></thead><tbody>
      ${documentosAgrupadosPorCategoria(docsSubtabActual).map(d=>`
        <tr>
          <td>${escapeHTML(d.nombre_archivo)}${documentoIaHTML(d)}</td>
          <td>${escapeHTML(CATEGORIA_DOCUMENTO_LABEL[d.categoria] || d.categoria)}</td>
          <td>${fmtBytes(d.tamano_bytes)}</td>
          <td>${escapeHTML(d.subido_por_nombre || '—')}</td>
          <td style="font-size:11.5px; white-space:nowrap;">${d.fecha_documento_es_del_acuerdo ? `${fechaDocumentoTexto(d.fecha_documento)}<div style="font-size:10.5px; color:var(--gray);">subido ${new Date(d.creado_en).toLocaleDateString('es-MX')}</div>` : new Date(d.creado_en).toLocaleDateString('es-MX')}</td>
          <td style="white-space:nowrap;">
            ${esVisualizableInline(d.nombre_archivo) ? `<a class="btn secondary" href="${API_BASE}documentos_descargar.php?id=${d.id}&inline=1" target="_blank" rel="noopener" style="padding:5px 10px; font-size:11px; text-decoration:none; display:inline-block;">Ver</a>` : ""}
            <a class="btn secondary" href="${API_BASE}documentos_descargar.php?id=${d.id}" style="padding:5px 10px; font-size:11px; text-decoration:none; display:inline-block;">Descargar</a>
            <button class="btn secondary" data-delete-documento="${d.id}" style="padding:5px 10px; font-size:11px;">Eliminar</button>
          </td>
        </tr>`).join("")}
    </tbody></table>` : `<div class="empty">Sin documentos ${DOCUMENTOS_SUBTAB==='amparo' ? 'de amparo' : 'del juicio'} subidos todavía.</div>`}
    `;
  }
  if(MODAL_TAB==='historial'){
    const hist = [...meta.historial].reverse();
    return `
    <div class="notice" style="margin-bottom:14px;">Visible solo para el Administrador. Registra cada cambio a los datos capturados manualmente de este asunto.</div>
    ${hist.length ? `<table><thead><tr><th>Fecha</th><th>Usuario</th><th>Campo</th><th>Antes</th><th>Después</th></tr></thead><tbody>
      ${hist.map(h=>`<tr><td style="font-size:11px;">${new Date(h.ts).toLocaleString('es-MX')}</td><td>${escapeHTML(h.usuario)}</td><td>${escapeHTML(h.campo)}</td><td style="color:var(--gray); font-size:11.5px;">${escapeHTML(h.antes||'—')}</td><td style="font-size:11.5px;">${escapeHTML(h.despues||'—')}</td></tr>`).join("")}
    </tbody></table>` : '<div class="empty">Sin cambios registrados todavía.</div>'}
    `;
  }
  if(MODAL_TAB==='demanda'){
    const faltantes = ['actor','demandado','giro_empresa','dom_demandado','puesto','fecha_ingreso','fecha_baja','salario_mensual','salario_diario']
      .filter(f=> k[f]===null || k[f]===undefined || k[f]==='');
    return `
    ${faltantes.length ? `<div class="legal-box" style="border-left-color:var(--amber); margin-bottom:14px;"><strong>Faltan datos para un escrito completo:</strong> ${faltantes.map(f=>{const d=EDITABLE_FIELDS.find(x=>x.key===f); return escapeHTML(d?d.label:f);}).join(', ')}. Complétalos en "Editar datos" para un mejor resultado; mientras tanto se dejarán líneas en blanco.</div>` : ''}
    <div class="notice" style="margin-bottom:14px;">Genera el documento Word (.docx) real, con el formato original del despacho, combinando la plantilla que elijas con los datos de este expediente. Administra las plantillas disponibles en "Formato de demanda" (menú, solo Administrador).</div>
    <div class="field" style="margin-bottom:14px; max-width:360px;"><label>Plantilla a usar</label>
      <select id="escritoPlantillaSelect" style="width:100%; padding:9px 11px; border:1px solid var(--border); border-radius:8px; background:var(--parchment); font-size:13px;">
        <option value="demanda">Demanda (plantilla del despacho)</option>
        ${PLANTILLAS_LIB.map(p=>`<option value="${p.id}">${escapeHTML(p.nombre)}</option>`).join("")}
      </select>
    </div>
    <div id="prestacionesRescisionPanel" style="display:none; margin-bottom:16px; border:1px solid var(--border); border-radius:10px; padding:14px 16px; background:var(--paper);">
      <div style="font-family:var(--serif); font-weight:700; font-size:14px; color:var(--ink); margin-bottom:8px;">Prestaciones a incluir (además de la rescisión, que siempre va)</div>
      <div class="notice" style="margin-bottom:10px;">Desmarca las que no apliquen a este caso. Las letras (B, C, D...) se acomodan solas según lo que dejes marcado.</div>
      ${PRESTACIONES_RESCISION_OPCIONES.map(o=>`
        <label style="display:flex; align-items:center; gap:8px; margin-bottom:6px; font-size:12.5px; color:var(--ink);">
          <input type="checkbox" class="prestacion-rescision-check" data-key="${o.key}" ${o.checkedPorDefecto?'checked':''}> ${escapeHTML(o.label)}
        </label>`).join("")}
    </div>
    <button class="btn" id="genDemandaBtn">Generar documento en Word (.docx)</button>
    <span id="genDemandaStatus" style="margin-left:10px; font-size:12px; color:var(--gray);"></span>
    `;
  }
  if(MODAL_TAB==='hechos') return `
    <div class="grid2">
      <div class="field"><label>Giro de la empresa</label><div class="v">${escapeHTML(k.giro_empresa||'—')}</div></div>
      <div class="field"><label>Hora del despido</label><div class="v">${escapeHTML(k.hora_despido||'—')}</div></div>
      <div class="field"><label>Quién despidió</label><div class="v">${escapeHTML(k.quien_despidio||'—')}</div></div>
      <div class="field"><label>Puesto de quien despidió</label><div class="v">${escapeHTML(k.puesto_despidio||'—')}</div></div>
    </div>
    <div class="divider"></div>
    <div class="field"><label>Testigos</label><div class="v">${escapeHTML(k.testigos||'—')}</div></div>
    <div class="field" style="margin-top:10px;"><label>Domicilios de testigos</label><div class="v">${escapeHTML(k.dom_testigos||'—')}</div></div>
    <div class="field" style="margin-top:10px;"><label>Domicilio del demandado</label><div class="v">${escapeHTML(k.dom_demandado||'—')}</div></div>
  `;
  if(MODAL_TAB==='interno') return `
    <div class="legal-box" style="margin-bottom:18px;">
      <div style="font-family:var(--serif); font-weight:700; font-size:14px; color:var(--ink); margin-bottom:8px;">Registrar convenio o pago</div>
      <div style="font-size:12px; color:#3c4a63; margin-bottom:10px;">Márcalo aquí en cuanto haya un convenio o un pago acordado — se guarda el monto y la fecha, y aparece automáticamente en "Cobros" y en la Agenda para darle seguimiento.</div>
      <label style="display:flex; align-items:center; gap:8px; margin-bottom:10px; font-size:12.5px; color:var(--ink);">
        <input type="checkbox" id="convenioManualActivo" ${meta.convenio_manual.activo?'checked':''}> Hubo convenio o pago acordado en este asunto
      </label>
      <div class="grid2">
        <div class="field"><label>Monto</label><input type="text" id="convenioManualMonto" value="${escapeHTML(meta.convenio_manual.monto||'')}" placeholder="$"></div>
        <div class="field"><label>Fecha a pagar</label><input type="date" id="convenioManualFecha" value="${meta.convenio_manual.fecha_pago||''}"></div>
      </div>
      <div style="margin-top:10px;"><button class="btn" id="saveConvenioManualBtn">Guardar convenio/pago</button> <span id="avisoClienteConvenio"></span></div>
    </div>
    <div class="grid2" style="margin-bottom:14px;">
      <div class="field">
        <label>Socio asignado${CURRENT_USER.role!=='Administrador'?' <span style="font-weight:400; color:var(--gray);">(solo lo cambia el administrador)</span>':''}</label>
        <select id="lawyerSelect" ${CURRENT_USER.role!=='Administrador'?'disabled':''} style="width:100%; padding:9px 11px; border:1px solid var(--border); border-radius:8px; background:var(--parchment); font-size:13px;">
          <option value="" ${!k.abogado_id?'selected':''}>Sin asignar</option>
          ${EQUIPO.map(u=>`<option value="${u.id}" ${k.abogado_id===u.id?'selected':''}>${escapeHTML(u.name)}</option>`).join("")}
        </select>
      </div>
      <div class="field">
        <label>Segundo socio (opcional)${(CURRENT_USER.role!=='Administrador' && k.abogado_id!==CURRENT_USER.id)?' <span style="font-weight:400; color:var(--gray);">(lo cambia el socio asignado)</span>':''}</label>
        <select id="lawyerSelect2" ${(CURRENT_USER.role!=='Administrador' && k.abogado_id!==CURRENT_USER.id)?'disabled':''} style="width:100%; padding:9px 11px; border:1px solid var(--border); border-radius:8px; background:var(--parchment); font-size:13px;">
          <option value="" ${!k.abogado_id_2?'selected':''}>Sin asignar</option>
          ${EQUIPO.map(u=>`<option value="${u.id}" ${k.abogado_id_2===u.id?'selected':''}>${escapeHTML(u.name)}</option>`).join("")}
        </select>
      </div>
    </div>
    <div class="notice" style="margin-bottom:14px;">Un asunto puede asignarse a dos socios a la vez si se apoyan entre ellos en el mismo caso — ambos ven el asunto en su agenda y pueden editarlo igual.</div>
    <div class="field" style="margin-top:14px;">
      <label>Notas internas del despacho</label>
      <textarea id="notasInternas" placeholder="Notas de seguimiento, acuerdos, pendientes...">${escapeHTML(meta.notas||'')}</textarea>
      ${dictadoBotonHTML('notasInternas')}
    </div>
    <label style="display:flex; align-items:center; gap:8px; margin-top:14px; font-size:12.5px; color:var(--ink);">
      <input type="checkbox" id="cobroPendiente" ${meta.cobro_pendiente?'checked':''}> Convenio pagado pendiente de cobro / seguimiento de pago
    </label>
    <label style="display:flex; align-items:center; gap:8px; margin-top:10px; font-size:12.5px; color:var(--ink);">
      <input type="checkbox" id="concluidoManual" ${meta.concluido_manual?'checked':''}> Marcar este asunto como <strong>Concluido</strong> (deja de contar como activo en tableros y filtros)
    </label>
    <div style="margin-top:18px;"><button class="btn" id="saveMetaBtn">Guardar cambios</button></div>
    <div class="divider"></div>
    <div style="font-family:var(--serif); font-weight:700; font-size:15px; color:var(--ink); margin-bottom:6px;">Acceso del cliente al portal</div>
    <div class="notice" style="margin-bottom:10px;">Comparte con tu cliente su apellido y este código, para que consulte su asunto en "Acceder como cliente" — sin este código no puede ver nada.</div>
    <div id="codigoAccesoBox" style="font-family:var(--mono); font-size:13px; color:var(--gray);"><span class="cargando-ola"><span style="animation-delay:0.00s">C</span><span style="animation-delay:0.08s">a</span><span style="animation-delay:0.16s">r</span><span style="animation-delay:0.24s">g</span><span style="animation-delay:0.32s">a</span><span style="animation-delay:0.40s">n</span><span style="animation-delay:0.48s">d</span><span style="animation-delay:0.56s">o</span><span style="animation-delay:0.64s"> </span><span style="animation-delay:0.72s">c</span><span style="animation-delay:0.80s">ó</span><span style="animation-delay:0.88s">d</span><span style="animation-delay:0.96s">i</span><span style="animation-delay:1.04s">g</span><span style="animation-delay:1.12s">o</span><span style="animation-delay:1.20s"> </span><span style="animation-delay:1.28s">d</span><span style="animation-delay:1.36s">e</span><span style="animation-delay:1.44s"> </span><span style="animation-delay:1.52s">a</span><span style="animation-delay:1.60s">c</span><span style="animation-delay:1.68s">c</span><span style="animation-delay:1.76s">e</span><span style="animation-delay:1.84s">s</span><span style="animation-delay:1.92s">o</span><span class="cargando-ola-pts"><i style="animation-delay:2.00s"></i><i style="animation-delay:2.08s"></i><i style="animation-delay:2.16s"></i></span></span></div>
    <button class="btn secondary" id="regenCodigoBtn" style="margin-top:8px;">Generar código nuevo (invalida el anterior)</button>
    ${CURRENT_USER.role==='Administrador' ? `
    <div class="divider"></div>
    <div style="font-family:var(--serif); font-weight:700; font-size:15px; color:var(--red); margin-bottom:6px;">Zona de riesgo</div>
    <div class="notice" style="margin-bottom:10px;">Borra este expediente por completo: datos, etapas, pagos, pendientes, notas, historial y documentos. No se puede deshacer — úsalo solo para corregir un asunto duplicado o dado de alta por error.</div>
    <button class="btn secondary" id="deleteExpedienteBtn" style="border-color:var(--red); color:var(--red);">Borrar este expediente</button>
    ` : ""}
  `;
  if(MODAL_TAB==='etapas'){
    const estancado = estancadoInfo(k);
    return `
    ${estancado ? `<div class="legal-box" style="border-left-color:var(--red); margin-bottom:16px;">
      <strong>&#9888; Este asunto podría estar atorado.</strong> Última etapa registrada: "${escapeHTML(estancado.ultima)}". Debió haberse registrado "${escapeHTML(estancado.siguiente)}" antes del ${fmtDate(dateToISO(estancado.expected))} (${estancado.diasAtraso} día(s) de atraso). Verifica el estado real ante el Tribunal.
    </div>` : ''}
    <div class="notice" style="margin-bottom:14px;">Marca cada etapa conforme vaya ocurriendo. Al registrar "Demanda presentada" el sistema deja de contar la prescripción de este asunto automáticamente. En las audiencias puedes capturar la fecha en que están agendadas aunque todavía no se celebren — eso es lo que le aparece a tu cliente como "próxima audiencia".</div>
    ${ETAPAS_DEF.map(def=>{
      const val = k_etapa_valor(meta, def.key);
      // Los citatorios de conciliación también se agendan con anticipación
      // (igual que una audiencia) -- antes solo tenían un campo de fecha
      // ambiguo ("¿ya pasó o está agendado?"), así que nunca aparecían en
      // Agenda como pendientes (11 nov 2026, bug real reportado por el
      // usuario: un citatorio agendado no se veía en ningún lado).
      const esAudiencia = def.key==='audiencia_preliminar' || def.key==='audiencia_juicio'
        || def.key==='conciliacion_primer_citatorio' || def.key==='conciliacion_segundo_citatorio';
      const esSentencia = def.key==='sentencia';
      const programada = (meta.etapas[def.key] && meta.etapas[def.key].fecha_programada) || '';
      const resultado = (meta.etapas[def.key] && meta.etapas[def.key].resultado) || '';
      const hora = (meta.etapas[def.key] && meta.etapas[def.key].hora) || '';
      return `<div style="display:flex; align-items:center; gap:12px; padding:10px 0; border-bottom:1px solid #f0ece1; flex-wrap:wrap;" data-etapa-row="${def.key}">
        <input type="checkbox" class="etapa-check" data-etapa="${def.key}" ${(val || (esAudiencia && programada))?'checked':''} style="width:16px;height:16px;">
        <div style="flex:1; min-width:200px;">
          <div style="font-size:13px; font-weight:600; color:var(--ink);">${escapeHTML(def.label)}</div>
          <div style="font-size:11px; color:var(--gray);">${escapeHTML(def.fundamento)}${def.plazoLabel? ' — '+escapeHTML(def.plazoLabel):''}</div>
        </div>
        ${esSentencia ? `<div style="text-align:right;"><label style="font-size:10px; color:var(--gray); display:block;">Resultado</label>
          <select class="etapa-resultado" data-etapa="${def.key}" style="padding:6px 8px; border:1px solid var(--brass-dim); border-radius:6px; font-size:12px;">
            <option value="">Sin registrar</option>
            <option value="favorable" ${resultado==='favorable'?'selected':''}>Favorable</option>
            <option value="parcial" ${resultado==='parcial'?'selected':''}>Parcialmente favorable</option>
            <option value="desfavorable" ${resultado==='desfavorable'?'selected':''}>Desfavorable</option>
          </select></div>` : ''}
        ${esAudiencia ? `<div style="text-align:right;"><label style="font-size:10px; color:var(--gray); display:block;">Fecha agendada</label><input type="date" class="etapa-fecha-programada" data-etapa="${def.key}" value="${programada}" style="padding:6px 8px; border:1px solid var(--brass-dim); border-radius:6px; font-size:12px;"></div>` : ''}
        ${esAudiencia && def.conHora ? `<div style="text-align:right;"><label style="font-size:10px; color:var(--gray); display:block;">Hora agendada</label><input type="time" class="etapa-hora" data-etapa="${def.key}" value="${hora}" style="padding:6px 8px; border:1px solid var(--border); border-radius:6px; font-size:12px;"></div>` : ''}
        <div style="text-align:right;"><label style="font-size:10px; color:var(--gray); display:block;">${esAudiencia?'Fecha en que se celebró':''}</label><input type="date" class="etapa-fecha" data-etapa="${def.key}" data-orig="${val||''}" value="${val||''}" style="padding:6px 8px; border:1px solid var(--border); border-radius:6px; font-size:12px;"></div>
        ${(!esAudiencia && def.conHora) ? `<div style="text-align:right;"><label style="font-size:10px; color:var(--gray); display:block;">Hora</label><input type="time" class="etapa-hora" data-etapa="${def.key}" value="${hora}" style="padding:6px 8px; border:1px solid var(--border); border-radius:6px; font-size:12px;"></div>` : ''}
      </div>`;
    }).join("")}
    <div style="margin-top:18px;"><button class="btn" id="saveEtapasBtn">Guardar etapas</button> <span id="avisoClienteEtapas"></span></div>
    `;
  }
  if(MODAL_TAB==='pendientes'){
    const items = meta.pendientes || [];
    return `
    <div class="notice" style="margin-bottom:14px;">Usa esto para cualquier término o actuación que no esté en la lista fija de etapas: audiencias programadas, objeciones, desahogos, vistas, recordatorios, etc.</div>
    <div id="pendientesList">
      ${items.map((it,i)=>`
        <div style="border:1px solid var(--border); border-radius:8px; padding:12px; margin-bottom:10px;" data-pend-row="${i}">
          <div class="field" style="margin-bottom:8px;"><label>Descripción</label><input type="text" class="pend-desc" value="${escapeHTML(it.descripcion||'')}" placeholder="p. ej. Objeciones a pruebas, término de 8 días"></div>
          <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(110px, 1fr)); gap:8px; align-items:end;">
            <div class="field"><label>Fecha de inicio</label><input type="date" class="pend-inicio" value="${it.fecha_inicio||''}"></div>
            <div class="field"><label>Hora (opcional)</label><input type="time" class="pend-hora" value="${horaCorta(it.hora)}"></div>
            <div class="field"><label>Días</label><input type="text" class="pend-dias" value="${it.dias!=null?it.dias:''}" placeholder="p. ej. 8"></div>
            <div class="field"><label>Tipo</label>
              <select class="pend-tipo" style="width:100%; padding:8px; border:1px solid var(--border); border-radius:6px; background:var(--parchment); font-size:12.5px;">
                <option value="habiles" ${it.tipo==='habiles'?'selected':''}>Hábiles</option>
                <option value="naturales" ${it.tipo==='naturales'?'selected':''}>Naturales</option>
                <option value="fecha_fija" ${it.tipo==='fecha_fija'?'selected':''}>Fecha fija (usar solo inicio)</option>
              </select>
            </div>
            <button class="btn secondary" data-remove-pend="${i}" style="padding:8px 10px; font-size:11px;">Quitar</button>
          </div>
          <label style="display:flex; align-items:center; gap:6px; font-size:12px; margin-top:8px;"><input type="checkbox" class="pend-cumplido" ${it.cumplido?'checked':''}> Cumplido</label>
        </div>`).join("") || '<div class="empty">Sin pendientes registrados.</div>'}
    </div>
    <button class="btn secondary" id="addPendBtn">+ Agregar pendiente</button>
    <div style="margin-top:18px;"><button class="btn" id="savePendBtn">Guardar pendientes</button></div>
    `;
  }
}

function k_etapa_valor(meta, key){
  return meta.etapas[key] && meta.etapas[key].fecha ? meta.etapas[key].fecha : '';
}

// (3-dic-2026) "09:30:00" de la base -> "09:30" para <input type="time"> y el calendario. Sin hora -> ''.
function horaCorta(h){
  const m = /^(\d{1,2}):(\d{2})/.exec(String(h||''));
  return m ? m[1].padStart(2,'0') + ':' + m[2] : '';
}

function readPagosFromDOM(){
  const rows = document.querySelectorAll('[data-pago-row]');
  const pagos = [];
  rows.forEach(r=>{
    const fecha = r.querySelector('.pago-fecha').value;
    const monto = r.querySelector('.pago-monto').value;
    const cobrado = r.querySelector('.pago-cobrado').checked;
    const fcInput = r.querySelector('.pago-fecha-cobro');
    // Mismo principio del 26 nov 2026 que en Etapas: ninguna fecha se
    // marca sola -- antes, el checkbox "Cobrado" marcado sin fecha de
    // cobro escrita rellenaba la fecha de hoy sola.
    const fecha_cobro = fcInput ? fcInput.value : '';
    const horaInput = r.querySelector('.pago-hora');
    const hora = horaInput ? horaInput.value : '';
    pagos.push({fecha, hora, monto, cobrado, fecha_cobro});
  });
  return pagos;
}

function readPrestacionesFromDOM(){
  const rows = document.querySelectorAll('[data-prestacion-row]');
  const prestaciones = [];
  rows.forEach(r=>{
    const concepto = r.querySelector('.prestacion-concepto').value.trim();
    const monto = r.querySelector('.prestacion-monto').value;
    if(concepto) prestaciones.push({concepto, monto});
  });
  return prestaciones;
}

// Tipos de término para la pestaña Pendientes (28 nov 2026). La fecha de
// inicio es la del acuerdo (criterio del Lic.: sobran días). Las audiencias
// van como "fecha fija" con la fecha de la audiencia.
const TERMINO_PRESETS = [
  {desc:'Réplica y objeciones (Art. 873-B LFT)', dias:8, tipo:'habiles'},
  {desc:'Contestación de la demanda (Art. 873-A LFT)', dias:15, tipo:'habiles'},
  {desc:'Contrarréplica (Art. 873-C LFT)', dias:5, tipo:'habiles'},
  {desc:'Manifestaciones sobre pruebas de la contrarréplica (Art. 873-C LFT)', dias:3, tipo:'habiles'},
  {desc:'Preparar audiencia preliminar', dias:null, tipo:'fecha_fija'},
  {desc:'Preparar audiencia de juicio', dias:null, tipo:'fecha_fija'},
  {desc:'Promover amparo directo (Art. 17 Ley de Amparo)', dias:15, tipo:'habiles'},
  {desc:'Promover amparo indirecto (Art. 17 Ley de Amparo)', dias:15, tipo:'habiles'},
  {desc:'Alegatos o amparo adhesivo (Art. 181 Ley de Amparo)', dias:15, tipo:'habiles'},
];

function readPendientesFromDOM(){
  const rows = document.querySelectorAll('[data-pend-row]');
  const items = [];
  rows.forEach(r=>{
    items.push({
      descripcion: r.querySelector('.pend-desc').value,
      fecha_inicio: r.querySelector('.pend-inicio').value,
      hora: r.querySelector('.pend-hora') ? r.querySelector('.pend-hora').value : '',
      dias: r.querySelector('.pend-dias').value,
      tipo: r.querySelector('.pend-tipo').value,
      cumplido: r.querySelector('.pend-cumplido').checked
    });
  });
  return items;
}

// Carga un archivo de imagen elegido del disco (no de la cámara) en un
// <img> para poder dibujarlo a un canvas — mismo punto de partida que usa
// la captura de cámara para poder reusar el visor de recorte.
function cargarImagenDesdeArchivo(file){
  return new Promise((resolve, reject)=>{
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = ()=>{ URL.revokeObjectURL(url); resolve(img); };
    img.onerror = ()=>{ URL.revokeObjectURL(url); reject(new Error('No se pudo leer la imagen.')); };
    img.src = url;
  });
}

// Abre una imagen elegida del disco en el visor de recorte. esMulti=true
// cuando viene de un lote de varias imágenes elegidas juntas: al confirmar
// se junta con las demás en FOTOS_CAPTURADAS (en vez de subirse sola) para
// armar un solo PDF, bien acomodado, con todas al terminar la cola.
async function iniciarCropArchivo(file, esMulti){
  const status = document.getElementById('documentoStatus');
  try{
    const img = await cargarImagenDesdeArchivo(file);
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    canvas.getContext('2d').drawImage(img, 0, 0);
    const rectReal = detectarBordeHoja(canvas);
    const dispW = Math.min(320, canvas.width);
    const scale = dispW / canvas.width;
    const dispH = Math.round(canvas.height * scale);
    CROP_PENDING = {
      canvas, scale, dispW, dispH,
      dataURL: canvas.toDataURL('image/jpeg', 0.9),
      rect: {x: rectReal.x*scale, y: rectReal.y*scale, w: rectReal.w*scale, h: rectReal.h*scale},
      origen: esMulti ? 'archivo_multi' : 'archivo', nombreOriginal: file.name,
    };
    if(status) status.textContent = '';
    renderModal();
  }catch(err){
    if(status) status.textContent = 'No se pudo abrir "' + file.name + '": ' + err.message;
    // si venía de un lote, no se atora ahí — sigue con la siguiente imagen
    if(esMulti && ARCHIVO_CROP_QUEUE.length) await iniciarCropArchivo(ARCHIVO_CROP_QUEUE.shift(), true);
    else renderModal();
  }
}

function bindModalTabEvents(){
  bindTribunalFieldEvents();
  bindTipoAsuntoField();
  document.querySelectorAll('[data-docsubtab]').forEach(btn=>{
    btn.addEventListener('click', ()=>{
      DOCUMENTOS_SUBTAB = btn.dataset.docsubtab;
      renderModal();
    });
  });
  const subirDocumentoBtn = document.getElementById('subirDocumentoBtn');
  if(subirDocumentoBtn){
    subirDocumentoBtn.addEventListener('click', async ()=>{
      const input = document.getElementById('documentoArchivo');
      const categoria = document.getElementById('documentoCategoria').value;
      const status = document.getElementById('documentoStatus');
      const files = Array.from(input.files || []);
      if(!files.length){ if(status) status.textContent = 'Elige uno o más archivos primero.'; return; }
      const esImagen = f => ['jpg','jpeg','png'].includes((f.name.split('.').pop() || '').toLowerCase());
      const imagenes = files.filter(esImagen);
      const otros = files.filter(f => !esImagen(f));

      // PDF/Word/Excel se suben tal cual, sin recorte.
      // (12-dic-2026) Si un archivo falla (p. ej. pesa más de 20 MB), se siguen subiendo los demás
      // y al final se dice cuáles no se subieron y por qué.
      if(otros.length){
        subirDocumentoBtn.disabled = true;
        const fallidos = [];
        let subidos = 0;
        for(let k = 0; k < otros.length; k++){
          const f = otros[k];
          const cuenta = otros.length > 1 ? (k + 1) + ' de ' + otros.length + ': ' : '';
          if(status) status.textContent = 'Subiendo ' + cuenta + f.name + '...';
          try{
            await subirDocumento(ACTIVE_CASE.id, f, categoria, pct=>{
              if(status) status.textContent = 'Subiendo ' + cuenta + f.name + ' (' + pct + '%)';
            });
            subidos++;
          }catch(err){
            fallidos.push(err.message.indexOf(f.name) >= 0 ? err.message : ('"' + f.name + '": ' + err.message));
          }
        }
        if(subidos) await loadDocumentos(ACTIVE_CASE.id);
        subirDocumentoBtn.disabled = false;
        if(fallidos.length){
          if(subidos) renderModal();
          const st = document.getElementById('documentoStatus');
          if(st) st.textContent = (subidos ? ('Se subieron ' + subidos + '. ') : '') + 'No se subieron: ' + fallidos.join(' | ');
          return;
        }
      }
      // Las imágenes pasan primero por el visor de recorte (con giro),
      // para poder ajustarlas a las orillas del documento antes de
      // subirlas — igual que las fotos tomadas con la cámara. Si se
      // eligió más de una junta, se recortan una por una y se arman en un
      // solo PDF al terminar; si es una sola, se sube directo al confirmar.
      if(imagenes.length > 1){
        ARCHIVO_CROP_QUEUE = imagenes.slice(1);
        await iniciarCropArchivo(imagenes[0], true);
      } else if(imagenes.length === 1){
        ARCHIVO_CROP_QUEUE = [];
        await iniciarCropArchivo(imagenes[0], false);
      } else {
        renderModal();
      }
    });
  }
  // Si el modal se volvió a renderizar (p.ej. al confirmar/cancelar un
  // recorte) y la cámara seguía abierta, el <video> es nuevo y perdió el
  // stream — hay que reconectarlo sin pedir permiso de nuevo.
  const camaraVideoEl = document.getElementById('camaraVideo');
  if(camaraVideoEl && CAMARA_STREAM && !camaraVideoEl.srcObject){
    camaraVideoEl.srcObject = CAMARA_STREAM;
  }
  const abrirCamaraBtn = document.getElementById('abrirCamaraBtn');
  if(abrirCamaraBtn){
    abrirCamaraBtn.addEventListener('click', async ()=>{
      if(!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia){
        alert('Este navegador no permite abrir la cámara desde aquí. Actualiza el navegador o usa uno más reciente.');
        return;
      }
      try{
        CAMARA_STREAM = await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}, width:{ideal:1600}}, audio:false});
        const video = document.getElementById('camaraVideo');
        video.srcObject = CAMARA_STREAM;
        video.style.display = 'block';
        abrirCamaraBtn.style.display = 'none';
        document.getElementById('capturarFotoBtn').style.display = '';
        document.getElementById('cerrarCamaraBtn').style.display = '';
      }catch(err){
        alert('No se pudo abrir la cámara: ' + err.message + '. Revisa que le hayas dado permiso de cámara a esta página.');
      }
    });
  }
  const capturarFotoBtn = document.getElementById('capturarFotoBtn');
  if(capturarFotoBtn){
    capturarFotoBtn.addEventListener('click', ()=>{
      const video = document.getElementById('camaraVideo');
      if(!video || !video.videoWidth) return;
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      canvas.getContext('2d').drawImage(video, 0, 0);
      const rectReal = detectarBordeHoja(canvas);
      const dispW = Math.min(320, canvas.width);
      const scale = dispW / canvas.width;
      const dispH = Math.round(canvas.height * scale);
      CROP_PENDING = {
        canvas, scale, dispW, dispH,
        dataURL: canvas.toDataURL('image/jpeg', 0.85),
        rect: {x: rectReal.x*scale, y: rectReal.y*scale, w: rectReal.w*scale, h: rectReal.h*scale},
        origen: 'camara',
      };
      renderModal();
    });
  }
  const cerrarCamaraBtn = document.getElementById('cerrarCamaraBtn');
  if(cerrarCamaraBtn){
    cerrarCamaraBtn.addEventListener('click', ()=>{ detenerCamara(); renderModal(); });
  }
  bindFotosPanelEvents();
  bindCropEvents();
  document.querySelectorAll('[data-delete-documento]').forEach(btn=>{
    btn.addEventListener('click', async ()=>{
      const id = parseInt(btn.dataset.deleteDocumento);
      const d = DOCUMENTOS_ACTIVOS.find(x=>x.id===id);
      if(!confirm('¿Eliminar el documento "'+(d?d.nombre_archivo:'')+'"? Esta acción no se puede deshacer.')) return;
      try{
        await api('POST', 'documentos_delete.php', {id});
        await loadDocumentos(ACTIVE_CASE.id);
        renderModal();
      }catch(err){ alert('No se pudo eliminar: ' + err.message); }
    });
  });
  // Confirmar la categoría que la IA sugirió al analizar el documento (11
  // nov 2026) -- siempre requiere este tap, nunca se aplica sola (ver
  // documentos_recategorizar.php).
  document.querySelectorAll('[data-documento-recategorizar]').forEach(btn=>{
    btn.addEventListener('click', async ()=>{
      const id = parseInt(btn.dataset.documentoRecategorizar);
      btn.disabled = true;
      try{
        await api('POST', 'documentos_recategorizar.php', {id});
        await loadDocumentos(ACTIVE_CASE.id);
        renderModal();
      }catch(err){ alert('No se pudo actualizar la categoría: ' + err.message); btn.disabled = false; }
    });
  });
  const exportarCalculoBtn = document.getElementById('exportarCalculoBtn');
  if(exportarCalculoBtn){
    exportarCalculoBtn.addEventListener('click', ()=> abrirCalculoPDF(ACTIVE_CASE));
  }
  const escritoPlantillaSelect = document.getElementById('escritoPlantillaSelect');
  const prestacionesRescisionPanel = document.getElementById('prestacionesRescisionPanel');
  if(escritoPlantillaSelect && prestacionesRescisionPanel){
    const togglePanel = ()=>{
      const opt = escritoPlantillaSelect.options[escritoPlantillaSelect.selectedIndex];
      const esRescision = opt && opt.textContent === NOMBRE_PLANTILLA_RESCISION_51;
      prestacionesRescisionPanel.style.display = esRescision ? 'block' : 'none';
    };
    escritoPlantillaSelect.addEventListener('change', togglePanel);
    togglePanel();
  }
  // Mostrar/ocultar en vivo los campos de Rescisión Art. 51 / Prima de
  // antigüedad en "Editar datos" según el "Tipo de demanda a presentar"
  // (11 nov 2026) -- nunca se re-renderiza el tab entero aquí (eso
  // perdería cualquier dato sin guardar que ya esté escrito en otro
  // campo visible), solo se alterna CSS sobre lo que ya está en el DOM.
  const tipoDemandaSelect = document.querySelector('[data-field="tipo_demanda"]');
  if(tipoDemandaSelect){
    tipoDemandaSelect.addEventListener('change', ()=>{
      const actual = tipoDemandaSelect.value;
      document.querySelectorAll('[data-tipo-demanda-scope]').forEach(div=>{
        div.style.display = div.dataset.tipoDemandaScope.split('|').includes(actual) ? '' : 'none';
      });
    });
  }
  const genDemandaBtn = document.getElementById('genDemandaBtn');
  if(genDemandaBtn){
    genDemandaBtn.addEventListener('click', async ()=>{
      const status = document.getElementById('genDemandaStatus');
      const select = document.getElementById('escritoPlantillaSelect');
      const elegido = select ? select.value : 'demanda';
      const opt = select ? select.options[select.selectedIndex] : null;
      const esRescision51 = opt && opt.textContent === NOMBRE_PLANTILLA_RESCISION_51;
      const extraTags = {};
      if(esRescision51){
        const selKeys = Array.from(document.querySelectorAll('.prestacion-rescision-check:checked')).map(c=>c.dataset.key);
        extraTags.prestaciones_opcionales = construirPrestacionesOpcionalesTexto(ACTIVE_CASE, selKeys);
      }
      genDemandaBtn.disabled = true;
      if(status) status.textContent = 'Generando...';
      const onDone = ()=>{ genDemandaBtn.disabled = false; if(status) status.textContent = 'Listo ✓ revisa tus descargas.'; };
      const onError = (err)=>{ genDemandaBtn.disabled = false; if(status) status.textContent = 'Error: ' + err.message; };
      if(elegido === 'demanda'){
        generarDemandaDocx(ACTIVE_CASE, onDone, onError);
      } else {
        try{
          const p = await api('GET', 'plantillas_get.php?id=' + elegido);
          generarDocxDesdePlantilla(ACTIVE_CASE, p.base64, p.nombre, onDone, onError, extraTags);
        }catch(err){ onError(err); }
      }
    });
  }
  const actualizarInformeBtn = document.getElementById('actualizarInformeBtn');
  if(actualizarInformeBtn){
    actualizarInformeBtn.addEventListener('click', ()=> cargarInformeEjecutivo(ACTIVE_CASE.id, true));
  }
  const agregarNotaBtn = document.getElementById('agregarNotaBtn');
  if(agregarNotaBtn){
    agregarNotaBtn.addEventListener('click', async ()=>{
      const texto = document.getElementById('nuevaNotaTexto').value.trim();
      if(!texto) return;
      agregarNotaBtn.disabled = true;
      try{
        await api('POST', 'expedientes_add_nota.php', {id: ACTIVE_CASE.id, texto});
        await refreshBootstrap();
        ACTIVE_CASE = findCase(ACTIVE_CASE.id);
        renderModal();
        renderViewBody();
        if(confirm('Nota guardada. ¿Quieres avisarle al cliente el avance por WhatsApp?')){
          abrirWhatsAppCliente(ACTIVE_CASE);
        }
      }catch(err){ alert('No se pudo guardar la nota: ' + err.message); agregarNotaBtn.disabled = false; }
    });
  }
  const saveConvenioManualBtn = document.getElementById('saveConvenioManualBtn');
  if(saveConvenioManualBtn){
    saveConvenioManualBtn.addEventListener('click', async ()=>{
      const activo = document.getElementById('convenioManualActivo').checked;
      const monto = document.getElementById('convenioManualMonto').value;
      const fecha_pago = document.getElementById('convenioManualFecha').value;
      try{
        // El servidor ya refleja el convenio también en la ficha de pagos (Cobros)
        // cuando queda activo, para que alimente la Agenda.
        await api('POST', 'expedientes_update_convenio.php', {id: ACTIVE_CASE.id, convenio_manual: {activo, monto, fecha_pago}});
        saveConvenioManualBtn.textContent = "Guardado ✓ — ya está en Cobros y en la Agenda";
        setTimeout(()=>{ if(saveConvenioManualBtn) saveConvenioManualBtn.textContent = "Guardar convenio/pago"; }, 2200);
        await refreshBootstrap();
        syncGoogleIfConnected();
        ACTIVE_CASE = findCase(ACTIVE_CASE.id);
        const avisoSpanConv = document.getElementById('avisoClienteConvenio');
        if(avisoSpanConv){
          avisoSpanConv.innerHTML = `<button class="btn secondary" id="avisarWhatsAppConvenioBtn" style="margin-left:8px;">📱 Avisar al cliente por WhatsApp</button>`;
          document.getElementById('avisarWhatsAppConvenioBtn').addEventListener('click', ()=> abrirWhatsAppCliente(ACTIVE_CASE));
        }
        renderViewBody();
      }catch(err){ alert('No se pudo guardar: ' + err.message); }
    });
  }
  const llenarDatosIABtn = document.getElementById('llenarDatosIABtn');
  if(llenarDatosIABtn) llenarDatosIABtn.addEventListener('click', ()=> abrirDatosIA(ACTIVE_CASE.id));
  const saveCamposBtn = document.getElementById('saveCamposBtn');
  if(saveCamposBtn){
    saveCamposBtn.addEventListener('click', async ()=>{
      const campos = {};
      document.querySelectorAll('.edit-field').forEach(inp=>{
        const field = inp.dataset.field;
        const nuevo = inp.value;
        const anterior = ACTIVE_CASE[field] != null ? String(ACTIVE_CASE[field]) : '';
        // Dejar el campo en blanco conserva el valor actual (no lo borra).
        if(nuevo !== anterior && nuevo !== '') campos[field] = nuevo;
      });
      saveCamposBtn.disabled = true;
      try{
        await persistTribunalesCustomNuevos();
        await api('POST', 'expedientes_update_campos.php', {id: ACTIVE_CASE.id, campos});
        saveCamposBtn.textContent = "Guardado ✓";
        setTimeout(()=>{ if(saveCamposBtn) saveCamposBtn.textContent = "Guardar datos del expediente"; }, 1600);
        await refreshBootstrap();
        syncGoogleIfConnected();
        ACTIVE_CASE = findCase(ACTIVE_CASE.id);
        renderModal();
        renderViewBody();
      }catch(err){ alert('No se pudo guardar: ' + err.message); }
      finally{ saveCamposBtn.disabled = false; }
    });
  }
  // Mantiene el checkbox de cada etapa sincronizado con su campo de fecha
  // (12 nov 2026, bug real reportado por el usuario: "corrijo la fecha...
  // lo dejo libre porque todavía no se da y no lo guarda"). Antes eran 2
  // controles sin relación entre sí -- si el abogado borraba "Fecha en
  // que se celebró" para dejarla en blanco, pero el checkbox seguía
  // marcado de cuando la etapa SÍ tenía fecha, el guardado (más abajo)
  // interpretaba "checkbox marcado + fecha vacía" como "márcala hecha HOY
  // sin fecha exacta" y rellenaba la fecha de hoy solo, deshaciendo en
  // silencio el borrado -- por eso parecía que "no guardaba".
  // (4-dic-2026, pedido del Lic.) En audiencias/citatorios la palomita = "tiene fecha" (agendada o celebrada);
  // para el sistema solo cuenta como CELEBRADA si tiene "Fecha en que se celebró".
  document.querySelectorAll('.etapa-fecha, .etapa-fecha-programada').forEach(inp=>{
    inp.addEventListener('input', ()=>{
      const row = inp.closest('[data-etapa-row]');
      const check = row ? row.querySelector('.etapa-check') : null;
      const f = row ? row.querySelector('.etapa-fecha') : null;
      const pr = row ? row.querySelector('.etapa-fecha-programada') : null;
      if(check) check.checked = !!((f && f.value) || (pr && pr.value));
    });
  });
  const saveEtapasBtn = document.getElementById('saveEtapasBtn');
  if(saveEtapasBtn){
    saveEtapasBtn.addEventListener('click', async ()=>{
      // (4-dic-2026, caso 463/2026, OK del Lic.) Audiencia agendada para el 12-ene-2027 quedó "celebrada" el 24-nov
      // (el día que se capturó). Una fecha de "celebrada" nueva no puede ser futura ni anterior a la fecha agendada.
      // Solo se revisan las fechas que se cambiaron ahora, para no trabar el guardado por datos viejos.
      const _h = new Date(); const hoyEt = `${_h.getFullYear()}-${String(_h.getMonth()+1).padStart(2,'0')}-${String(_h.getDate()).padStart(2,'0')}`;
      const erroresEt = [];
      document.querySelectorAll('[data-etapa-row]').forEach(row=>{
        const inp = row.querySelector('.etapa-fecha');
        const f = inp ? inp.value : '';
        const def = ETAPAS_DEF.find(d=> d.key === row.dataset.etapaRow);
        const nombre = def ? def.label : row.dataset.etapaRow;
        // (4-dic) Palomita sin fecha: antes se descartaba en silencio y parecía que "no guardaba".
        const chk = row.querySelector('.etapa-check');
        const progInput = row.querySelector('.etapa-fecha-programada');
        const prog = progInput ? progInput.value : '';
        if(chk && chk.checked && !f && !prog){
          erroresEt.push(progInput
            ? `"${nombre}": está palomeada pero sin fecha. Pon la "Fecha agendada" (o la fecha en que se celebró, si ya ocurrió), o quita la palomita.`
            : `"${nombre}": está palomeada pero sin fecha. Escribe la fecha en que ocurrió; si todavía no ocurre, quita la palomita.`);
          return;
        }
        if(!f || f === (inp.dataset.orig || '')) return;
        if(f > hoyEt){
          erroresEt.push(`"${nombre}": la fecha ${fmtDate(f)} todavía no llega. Si es una audiencia, ponla en "Fecha agendada"; la de "celebrada" solo se llena cuando ya ocurrió.`);
        } else if(prog && f < prog){
          erroresEt.push(`"${nombre}": está agendada para el ${fmtDate(prog)}, pero pusiste que se celebró el ${fmtDate(f)}. La fecha de "celebrada" solo se llena cuando la audiencia ya ocurrió. Si aún no se celebra, deja vacía esa casilla.`);
        }
      });
      if(erroresEt.length){ alert('No se guardó. Revisa:\n\n' + erroresEt.join('\n\n')); return; }
      const etapas = {};
      document.querySelectorAll('[data-etapa-row]').forEach(row=>{
        const key = row.dataset.etapaRow;
        const checked = row.querySelector('.etapa-check').checked;
        const fecha = row.querySelector('.etapa-fecha').value;
        const progInput = row.querySelector('.etapa-fecha-programada');
        const fecha_programada = progInput ? progInput.value : '';
        const resInput = row.querySelector('.etapa-resultado');
        const resultado = resInput ? resInput.value : '';
        const horaInput = row.querySelector('.etapa-hora');
        const hora = horaInput ? horaInput.value : '';
        // Bug real (26 nov 2026, varios expedientes con etapas "celebradas"
        // justo el día de hoy sin que nadie lo haya confirmado así) +
        // decisión explícita del usuario el mismo día: "ninguna fecha debe
        // marcarse sola o la mete el abogado o la mete la IA". Antes, el
        // checkbox marcado sin fecha escrita se interpretaba como "márcala
        // hecha HOY sin fecha exacta" y rellenaba la fecha de hoy solo --
        // se quita del todo, para CUALQUIER etapa: la fecha celebrada solo
        // se guarda si de verdad se escribió a mano (o la llenó alguno de
        // los mecanismos de IA con evidencia literal, que no pasan por
        // este formulario).
        if(checked || fecha || fecha_programada || resultado || hora) etapas[key] = {fecha, fecha_programada, resultado, hora};
      });
      try{
        // El servidor activa amparo_activo/amparo_presentado automáticamente
        // si se registra fecha en la etapa "Amparo directo presentado".
        await api('POST', 'expedientes_update_etapas.php', {id: ACTIVE_CASE.id, etapas});
        saveEtapasBtn.textContent = "Guardado ✓";
        setTimeout(()=>{ if(saveEtapasBtn) saveEtapasBtn.textContent = "Guardar etapas"; }, 1600);
        await refreshBootstrap();
        syncGoogleIfConnected();
        ACTIVE_CASE = findCase(ACTIVE_CASE.id);
        const avisoSpan = document.getElementById('avisoClienteEtapas');
        if(avisoSpan){
          avisoSpan.innerHTML = `<button class="btn secondary" id="avisarWhatsAppEtapasBtn" style="margin-left:8px;">📱 Avisar al cliente por WhatsApp</button>`;
          document.getElementById('avisarWhatsAppEtapasBtn').addEventListener('click', ()=> abrirWhatsAppCliente(findCase(ACTIVE_CASE.id)));
        }
        renderViewBody();
      }catch(err){ alert('No se pudo guardar: ' + err.message); }
    });
  }
  const addPendBtn = document.getElementById('addPendBtn');
  if(addPendBtn){
    addPendBtn.addEventListener('click', ()=>{
      const list = document.getElementById('pendientesList');
      const empty = list.querySelector('.empty');
      if(empty) empty.remove();
      const div = document.createElement('div');
      div.style.cssText = 'border:1px solid var(--border); border-radius:8px; padding:12px; margin-bottom:10px;';
      div.setAttribute('data-pend-row', '');
      div.innerHTML = `
        <div class="field" style="margin-bottom:8px;"><label>Tipo de término (llena solo el plazo)</label>
          <select class="pend-preset" style="width:100%; padding:8px; border:1px solid var(--border); border-radius:6px; background:var(--parchment); font-size:12.5px;">
            <option value="">— Otro (escribir a mano) —</option>
            ${TERMINO_PRESETS.map((t,i)=>`<option value="${i}">${escapeHTML(t.desc)}</option>`).join('')}
          </select>
        </div>
        <div class="field" style="margin-bottom:8px;"><label>Descripción</label><input type="text" class="pend-desc" placeholder="p. ej. Objeciones a pruebas, término de 8 días"></div>
        <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(110px, 1fr)); gap:8px; align-items:end;">
          <div class="field"><label>Fecha de inicio</label><input type="date" class="pend-inicio"></div>
          <div class="field"><label>Hora (opcional)</label><input type="time" class="pend-hora"></div>
          <div class="field"><label>Días</label><input type="text" class="pend-dias" placeholder="p. ej. 8"></div>
          <div class="field"><label>Tipo</label>
            <select class="pend-tipo" style="width:100%; padding:8px; border:1px solid var(--border); border-radius:6px; background:var(--parchment); font-size:12.5px;">
              <option value="habiles">Hábiles</option>
              <option value="naturales">Naturales</option>
              <option value="fecha_fija">Fecha fija (usar solo inicio)</option>
            </select>
          </div>
          <button type="button" class="btn secondary" data-remove-pend-row style="padding:8px 10px; font-size:11px;">Quitar</button>
        </div>
        <label style="display:flex; align-items:center; gap:6px; font-size:12px; margin-top:8px;"><input type="checkbox" class="pend-cumplido"> Cumplido</label>`;
      list.appendChild(div);
      div.querySelector('[data-remove-pend-row]').addEventListener('click', ()=> div.remove());
      div.querySelector('.pend-preset').addEventListener('change', (ev)=>{
        const t = TERMINO_PRESETS[ev.target.value];
        if(!t) return;
        div.querySelector('.pend-desc').value = t.desc;
        div.querySelector('.pend-dias').value = t.dias != null ? t.dias : '';
        div.querySelector('.pend-tipo').value = t.tipo;
      });
    });
  }
  document.querySelectorAll('[data-remove-pend]').forEach(btn=>{
    btn.addEventListener('click', ()=>{ btn.closest('[data-pend-row]').remove(); });
  });
  const savePendBtn = document.getElementById('savePendBtn');
  if(savePendBtn){
    savePendBtn.addEventListener('click', async ()=>{
      try{
        await api('POST', 'expedientes_update_pendientes.php', {id: ACTIVE_CASE.id, pendientes: readPendientesFromDOM()});
        savePendBtn.textContent = "Guardado ✓";
        setTimeout(()=>{ if(savePendBtn) savePendBtn.textContent = "Guardar pendientes"; }, 1600);
        await refreshBootstrap();
        syncGoogleIfConnected();
        ACTIVE_CASE = findCase(ACTIVE_CASE.id);
        renderModal();
        renderViewBody();
      }catch(err){ alert('No se pudo guardar: ' + err.message); }
    });
  }
  const addPagoBtn = document.getElementById('addPagoBtn');
  if(addPagoBtn){
    addPagoBtn.addEventListener('click', ()=>{
      const list = document.getElementById('pagosList');
      const div = document.createElement('div');
      div.style.cssText = 'border:1px solid var(--border); border-radius:8px; padding:12px; margin-bottom:8px;';
      div.setAttribute('data-pago-row', '');
      div.innerHTML = `
        <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(130px, 1fr)); gap:10px;">
          <div class="field"><label>Fecha de pago programada</label><input type="date" class="pago-fecha"></div>
          <div class="field"><label>Hora (opcional)</label><input type="time" class="pago-hora"></div>
          <div class="field"><label>Monto (opcional)</label><input type="text" class="pago-monto" placeholder="$"></div>
        </div>
        <div style="display:flex; align-items:center; gap:14px; margin-top:8px; flex-wrap:wrap;">
          <label style="display:flex; align-items:center; gap:6px; font-size:12.5px;"><input type="checkbox" class="pago-cobrado"> Cobrado</label>
          <div class="field" style="margin:0;"><label>Fecha de cobro real</label><input type="date" class="pago-fecha-cobro"></div>
          <button type="button" class="btn secondary" data-remove-pago-row style="padding:5px 10px; font-size:11px; margin-left:auto;">Quitar</button>
        </div>`;
      list.appendChild(div);
      div.querySelector('[data-remove-pago-row]').addEventListener('click', ()=> div.remove());
    });
  }
  document.querySelectorAll('[data-remove-pago]').forEach(btn=>{
    btn.addEventListener('click', ()=>{ btn.closest('[data-pago-row]').remove(); });
  });
  const savePagosBtn = document.getElementById('savePagosBtn');
  if(savePagosBtn){
    savePagosBtn.addEventListener('click', async ()=>{
      try{
        await api('POST', 'expedientes_update_pagos.php', {id: ACTIVE_CASE.id, pagos: readPagosFromDOM()});
        savePagosBtn.textContent = "Guardado ✓";
        setTimeout(()=>{ if(savePagosBtn) savePagosBtn.textContent = "Guardar cobros"; }, 1600);
        await refreshBootstrap();
        syncGoogleIfConnected();
        ACTIVE_CASE = findCase(ACTIVE_CASE.id);
        renderModal();
        renderViewBody();
      }catch(err){ alert('No se pudo guardar: ' + err.message); }
    });
  }
  const addPrestacionBtn = document.getElementById('addPrestacionBtn');
  if(addPrestacionBtn){
    addPrestacionBtn.addEventListener('click', ()=>{
      const list = document.getElementById('prestacionesList');
      const div = document.createElement('div');
      div.style.cssText = 'display:grid; grid-template-columns:2fr 1fr auto; gap:10px; align-items:end; margin-bottom:8px;';
      div.setAttribute('data-prestacion-row', '');
      div.innerHTML = `
        <div class="field" style="margin:0;"><label>Concepto</label><input type="text" class="prestacion-concepto" placeholder="Ej. Fondo de ahorro"></div>
        <div class="field" style="margin:0;"><label>Monto</label><input type="text" class="prestacion-monto" placeholder="$"></div>
        <button type="button" class="btn secondary" data-remove-prestacion-row style="padding:8px 10px; font-size:11px;">Quitar</button>`;
      list.appendChild(div);
      div.querySelector('[data-remove-prestacion-row]').addEventListener('click', ()=> div.remove());
    });
  }
  document.querySelectorAll('[data-remove-prestacion]').forEach(btn=>{
    btn.addEventListener('click', ()=>{ btn.closest('[data-prestacion-row]').remove(); });
  });
  const savePrestacionesBtn = document.getElementById('savePrestacionesBtn');
  if(savePrestacionesBtn){
    savePrestacionesBtn.addEventListener('click', async ()=>{
      const status = document.getElementById('prestacionesStatus');
      savePrestacionesBtn.disabled = true;
      try{
        await api('POST', 'expedientes_update_prestaciones.php', {id: ACTIVE_CASE.id, prestaciones: readPrestacionesFromDOM()});
        if(status) status.textContent = 'Guardado ✓';
        setTimeout(()=>{ if(status) status.textContent = ''; }, 1600);
        await refreshBootstrap();
        ACTIVE_CASE = findCase(ACTIVE_CASE.id);
        renderModal();
      }catch(err){
        if(status) status.textContent = 'Error: ' + err.message;
      } finally {
        savePrestacionesBtn.disabled = false;
      }
    });
  }
  document.querySelectorAll('.amparo-instancia .ai-organo').forEach(sel=>{
    sel.addEventListener('change', ()=>{
      const otro = sel.parentElement.querySelector('.ai-organo-otro');
      otro.style.display = sel.value === AMPARO_TRIBUNAL_OTRO ? '' : 'none';
    });
  });
  const saveAmparoBtn = document.getElementById('saveAmparoBtn');
  if(saveAmparoBtn){
    saveAmparoBtn.addEventListener('click', async ()=>{
      // Las notas ya no se capturan aquí (pedido del usuario: menos campos
      // en Amparo) -- si un expediente viejo ya tenía notas, se mandan tal
      // cual para no perderlas al guardar, aunque ya no se puedan editar
      // desde esta pestaña.
      const metaActual = getMeta(ACTIVE_CASE.id);
      const instancias = leerAmparoInstancias();
      try{
        await api('POST', 'expedientes_update_amparo.php', {
          id: ACTIVE_CASE.id,
          amparo_activo: document.getElementById('amparoActivo').checked,
          amparo_fecha_notif: document.getElementById('amparoFecha').value,
          amparo_tribunal: instancias[0] ? instancias[0].organo : '',
          amparo_expediente: instancias[0] ? instancias[0].expediente : '',
          amparo_instancias: instancias,
          amparo_notas: metaActual.amparo_notas || ''
        });
        saveAmparoBtn.textContent = "Guardado ✓";
        setTimeout(()=>{ if(saveAmparoBtn) saveAmparoBtn.textContent = "Guardar datos de amparo"; }, 1600);
        await refreshBootstrap();
        syncGoogleIfConnected();
        ACTIVE_CASE = findCase(ACTIVE_CASE.id);
        renderModal();
        renderViewBody();
      }catch(err){ alert('No se pudo guardar: ' + err.message); }
    });
  }
  const addAvisoBtn = document.getElementById('addAvisoBtn');
  if(addAvisoBtn){
    addAvisoBtn.addEventListener('click', async ()=>{
      const resumen = document.getElementById('avisoResumen').value.trim();
      if(!resumen){ alert('Escribe qué encontraste (o "sin novedades").'); return; }
      addAvisoBtn.disabled = true;
      try{
        await api('POST', 'avisos_create.php', {
          expediente_id: ACTIVE_CASE.id,
          fuente: document.getElementById('avisoFuente').value,
          fecha_publicacion: document.getElementById('avisoFecha').value,
          resumen,
          url_verificacion: document.getElementById('avisoUrl').value.trim(),
        });
        await loadAvisosBoletin();
        ACTIVE_CASE = findCase(ACTIVE_CASE.id);
        renderModal();
      }catch(err){ alert('No se pudo registrar: ' + err.message); }
      finally{ addAvisoBtn.disabled = false; }
    });
  }
  const codigoBox = document.getElementById('codigoAccesoBox');
  if(codigoBox){
    api('GET', 'expedientes_access_code.php?id=' + ACTIVE_CASE.id)
      .then(r=>{ if(codigoBox) codigoBox.innerHTML = `<span class="badge codigo" style="font-size:13px; padding:6px 12px;">${escapeHTML(r.codigo_acceso)}</span>`; })
      .catch(err=>{ if(codigoBox) codigoBox.textContent = 'No se pudo cargar: ' + err.message; });
  }
  const regenCodigoBtn = document.getElementById('regenCodigoBtn');
  if(regenCodigoBtn){
    regenCodigoBtn.addEventListener('click', async ()=>{
      if(!confirm('¿Generar un código nuevo? El código anterior dejará de funcionar de inmediato.')) return;
      try{
        const r = await api('POST', 'expedientes_access_code.php', {id: ACTIVE_CASE.id});
        const box = document.getElementById('codigoAccesoBox');
        if(box) box.innerHTML = `<span class="badge codigo" style="font-size:13px; padding:6px 12px;">${escapeHTML(r.codigo_acceso)}</span>`;
      }catch(err){ alert('No se pudo generar el código: ' + err.message); }
    });
  }
  const saveBtn = document.getElementById('saveMetaBtn');
  if(saveBtn){
    saveBtn.addEventListener('click', async ()=>{
      try{
        await api('POST', 'expedientes_update_interno.php', {
          id: ACTIVE_CASE.id,
          notas: document.getElementById('notasInternas').value,
          cobro_pendiente: document.getElementById('cobroPendiente').checked,
          concluido_manual: document.getElementById('concluidoManual').checked,
          abogado_id: document.getElementById('lawyerSelect').value,
          abogado_id_2: document.getElementById('lawyerSelect2').value
        });
        saveBtn.textContent = "Guardado ✓";
        setTimeout(()=>{ if(saveBtn) saveBtn.textContent = "Guardar cambios"; }, 1600);
        await refreshBootstrap();
        ACTIVE_CASE = findCase(ACTIVE_CASE.id);
        renderViewBody();
      }catch(err){ alert('No se pudo guardar: ' + err.message); }
    });
  }
  const deleteBtn = document.getElementById('deleteExpedienteBtn');
  if(deleteBtn){
    deleteBtn.addEventListener('click', async ()=>{
      const k = ACTIVE_CASE;
      if(!confirm('¿Borrar por completo el expediente de "'+(k.actor||'sin nombre')+'" vs "'+(k.demandado||'')+'"? Se perderán sus datos, etapas, pagos, pendientes, notas, historial y documentos. Esto NO se puede deshacer.')) return;
      if(!confirm('Confírmalo una vez más: se va a borrar permanentemente. ¿Continuar?')) return;
      deleteBtn.disabled = true; deleteBtn.textContent = 'Borrando…';
      try{
        await api('POST', 'expedientes_delete.php', {id: k.id});
        closeModal();
        await refreshBootstrap();
        VIEW = 'tablero';
        render();
      }catch(err){
        alert('No se pudo borrar: ' + err.message);
        deleteBtn.disabled = false; deleteBtn.textContent = 'Borrar este expediente';
      }
    });
  }
}

// ---------------------------------------------------------------
// Vista previa del portal-cliente para un caso (desde "Vista de portal cliente")
// ---------------------------------------------------------------
function openClientPreviewModal(k){
  const overlay = document.getElementById('modalOverlay');
  overlay.innerHTML = `<div class="modal" style="max-width:560px;">
    <div class="modal-head"><button class="close" id="modalClose">&times;</button>
      <h2>Vista previa — portal cliente</h2><div class="sub">Lo que vería ${escapeHTML(k.actor)}</div>
    </div>
    <div class="modal-body">${clientCardHTML(k)}</div>
  </div>`;
  overlay.classList.add('show');
  document.getElementById('modalClose').addEventListener('click', closeModal);
  overlay.addEventListener('click', (e)=>{ if(e.target===overlay) closeModal(); });
}

// ---------------------------------------------------------------
// Portal de cliente real
// ---------------------------------------------------------------
function clientPortalHTML(){
  return `<div id="clientArea">${clientSearchHTML()}</div>`;
}
function clientSearchHTML(){
  return `
  <div class="client-search">
    <h2>Consulta tu asunto</h2>
    <p>Ingresa tu apellido paterno y el código de acceso que te proporcionó el despacho, para ver el estatus.</p>
    <input type="text" id="cApellido" placeholder="Tu apellido paterno">
    <input type="text" id="cCodigo" placeholder="Código de acceso" style="text-transform:uppercase;">
    <button class="btn" id="cSearchBtn" style="width:100%; margin-top:6px;">Consultar</button>
    <div id="cResult"></div>
    <div class="notice" style="text-align:left;">¿No tienes tu código de acceso? Contacta directamente a tu abogado/a en el despacho.</div>
    <div style="margin-top:16px;"><button class="link-btn" id="backToStaffBtn" type="button">&#8592; Soy parte del despacho, iniciar sesión</button></div>
  </div>`;
}
function bindClientPortal(){
  const btn = document.getElementById('cSearchBtn');
  if(!btn) return;
  const back = document.getElementById('backToStaffBtn');
  if(back) back.addEventListener('click', ()=>{ CURRENT_USER = null; VIEW = 'tablero'; render(); });
  btn.addEventListener('click', async ()=>{
    const ape = (document.getElementById('cApellido').value||'').trim();
    const codigo = (document.getElementById('cCodigo').value||'').trim();
    const res = document.getElementById('cResult');
    if(!ape || !codigo){ res.innerHTML = `<div class="notice">Ingresa tu apellido y código de acceso para continuar.</div>`; return; }
    btn.disabled = true; btn.textContent = 'Consultando…';
    try{
      const data = await api('POST', 'portal_cliente.php', {apellido: ape, codigo});
      CLIENT_CASE = data.expediente;
      res.innerHTML = `<div class="client-result">${clientCardHTML(CLIENT_CASE)}</div>`;
    }catch(err){
      res.innerHTML = `<div class="notice">${escapeHTML(err.message)}</div>`;
    }finally{
      btn.disabled = false; btn.textContent = 'Consultar';
    }
  });
}

// ---------------------------------------------------------------
// Traducción de las etapas técnicas del juicio a lenguaje llano para el
// cliente — sin fundamentos legales ni tecnicismos, para que entienda su
// caso sin tener que llamar a preguntar qué significa lo que ve.
// ---------------------------------------------------------------
const ETAPA_CLIENTE_LABEL = {
  conciliacion_prejudicial: 'Tu abogado(a) buscó un arreglo directo con la empresa',
  conciliacion_solicitada: 'Se inició el trámite de conciliación con la empresa',
  conciliacion_primer_citatorio: 'Tienes tu primera cita de conciliación con la empresa',
  conciliacion_segundo_citatorio: 'Tienes tu segunda cita de conciliación con la empresa',
  conciliacion_convenio: 'Se llegó a un convenio con la empresa',
  constancia_no_conciliacion: 'No se llegó a un acuerdo con la empresa; se procede a demandar',
  demanda_presentada: 'Se presentó tu demanda ante el Tribunal',
  prevencion: 'El Tribunal pidió corregir o aclarar algo de la demanda',
  demanda_admitida: 'El Tribunal admitió tu demanda',
  emplazamiento: 'Se notificó oficialmente a la empresa de la demanda',
  contestacion_recibida: 'La empresa ya respondió a la demanda',
  objeciones_replica: 'Se están revisando las pruebas presentadas por la empresa',
  contrarreplica: 'La empresa respondió a nuestras observaciones sobre sus pruebas',
  manifestaciones_3dias: 'Última revisión de pruebas antes de la audiencia',
  audiencia_preliminar: 'Se realizó la audiencia donde se organizó tu caso',
  audiencia_juicio: 'Se realizó la audiencia donde se presentaron las pruebas',
  sentencia: 'El Tribunal ya emitió su resolución',
  amparo_directo: 'Se presentó un amparo para revisar la resolución',
  amparo_resuelto: 'El Tribunal Colegiado ya resolvió el amparo',
  ejecucion: 'Se está haciendo cumplir la resolución (pago y/o reinstalación)',
};
const ETAPA_CLIENTE_SIGUIENTE = {
  conciliacion_prejudicial: 'Si no hay arreglo directo, se presentará la solicitud de conciliación ante el Centro correspondiente.',
  conciliacion_solicitada: 'Se espera la audiencia de conciliación con la empresa.',
  conciliacion_primer_citatorio: 'Se espera el resultado de esa cita de conciliación.',
  conciliacion_segundo_citatorio: 'Se espera el resultado de esa cita de conciliación.',
  conciliacion_convenio: 'Tu abogado(a) le dará seguimiento al cumplimiento del convenio.',
  constancia_no_conciliacion: 'Tu abogado(a) está preparando la demanda para presentarla ante el Tribunal.',
  demanda_presentada: 'El Tribunal debe admitir la demanda y ordenar notificar a la empresa.',
  prevencion: 'Tu abogado(a) corregirá o aclarará lo que pidió el Tribunal para que se admita la demanda.',
  demanda_admitida: 'Se notificará formalmente a la empresa demandada.',
  emplazamiento: 'Se espera la respuesta de la empresa a la demanda.',
  contestacion_recibida: 'Se revisarán las pruebas que ofreció la empresa.',
  objeciones_replica: 'La empresa podrá responder a nuestras observaciones sobre sus pruebas.',
  contrarreplica: 'Se preparará la audiencia donde se organizará el caso.',
  manifestaciones_3dias: 'Se preparará la audiencia donde se organizará el caso.',
  audiencia_preliminar: 'Se espera la fecha de la audiencia donde se presentan las pruebas.',
  audiencia_juicio: 'Se espera la resolución del Tribunal.',
  sentencia: 'Tu abogado(a) revisará si conviene alguna acción adicional o se procede a hacerla cumplir.',
  amparo_directo: 'Se espera la resolución del Tribunal Colegiado sobre el amparo.',
  amparo_resuelto: 'El Tribunal laboral debe cumplir lo que resolvió el Colegiado.',
  ejecucion: 'Tu abogado(a) da seguimiento a que la empresa pague y/o te reinstale.',
};

// Igual que etapaActualInfo, pero en el idioma que le sirve al cliente: sin
// fundamentos legales ni nombres técnicos.
function clienteEstadoInfo(kase){
  const meta = getMeta(kase.id);
  let ultimaIdx = -1;
  for(let i=0;i<ETAPAS_DEF.length;i++){
    if(meta.etapas[ETAPAS_DEF[i].key] && meta.etapas[ETAPAS_DEF[i].key].fecha) ultimaIdx = i;
  }
  if(ultimaIdx >= 0){
    const def = ETAPAS_DEF[ultimaIdx];
    return {
      label: ETAPA_CLIENTE_LABEL[def.key] || def.label,
      fecha: meta.etapas[def.key].fecha,
      hora: def.conHora ? (meta.etapas[def.key].hora || null) : null,
      siguiente: ETAPA_CLIENTE_SIGUIENTE[def.key] || 'Tu abogado(a) te informará del siguiente paso.',
      completado: []
    };
  }
  const stage = caseStage(kase);
  if(stage === 'pagado') return {label:'Tu caso concluyó: el convenio ya fue pagado.', fecha: kase.fecha_baja, siguiente: null};
  if(stage === 'desistio') return {label:'Este caso fue cerrado.', fecha: kase.fecha_baja, siguiente: null};
  if(stage === 'convenio') return {label:'Se llegó a un convenio con la empresa; está pendiente el pago.', fecha: null, siguiente: 'En cuanto se confirme el pago, tu abogado(a) te avisará.'};
  if(stage === 'juicio') return {label:'Tu demanda ya fue presentada; el caso está en trámite ante el Tribunal.', fecha: kase.fecha_baja, siguiente: 'Tu abogado(a) le dará seguimiento a cada paso del juicio.'};
  if(stage === 'constancia_demanda') return {label:'Terminó la conciliación sin acuerdo; tu abogado(a) está preparando la demanda.', fecha: kase.fecha_constancia, siguiente: ETAPA_CLIENTE_SIGUIENTE.constancia_no_conciliacion};
  if(kase.fecha_inicio_conciliacion) return {label:'Se está llevando a cabo el proceso de conciliación con la empresa.', fecha: kase.fecha_inicio_conciliacion, siguiente: ETAPA_CLIENTE_SIGUIENTE.conciliacion_solicitada};
  return {label:'Tu caso quedó registrado; tu abogado(a) está iniciando el trámite de conciliación.', fecha: kase.fecha_baja, siguiente: 'Se presentará la solicitud de conciliación ante el Centro correspondiente.'};
}

function clientCardHTML(k){
  const meta = getMeta(k.id);
  const estado = clienteEstadoInfo(k);
  const dias = estado.fecha ? daysBetween(parseDate(estado.fecha), new Date()) : null;
  const steps = clientTimeline(k);
  const conv = tieneConvenio(k);
  return `
  <div class="panel" style="text-align:left;">
    <div class="panel-body" style="padding:22px 24px;">
      <div style="font-family:var(--serif); font-size:18px; font-weight:700; color:var(--ink);">${escapeHTML(k.actor)}</div>
      <div style="font-size:12px; color:var(--gray); margin-top:2px; margin-bottom:16px;">Expediente ${escapeHTML(k.exp||'—')} &middot; ${escapeHTML(assignedLawyer(k))}</div>

      <div class="legal-box" style="margin-bottom:16px;">
        <div style="font-size:10.5px; text-transform:uppercase; letter-spacing:.06em; color:var(--brass); margin-bottom:4px;">Cómo va tu caso ahora mismo</div>
        <div style="font-size:15px; font-weight:700; color:var(--ink); line-height:1.4;">${escapeHTML(estado.label)}</div>
        ${estado.fecha ? `<div style="font-size:12px; color:#3c4a63; margin-top:4px;">${estado.hora ? 'El '+fmtDate(estado.fecha)+' a las '+escapeHTML(estado.hora)+' hrs' : 'Desde el '+fmtDate(estado.fecha)+(dias!=null? ' ('+dias+' día(s))':'')}</div>` : ''}
      </div>

      ${estado.siguiente ? `<div style="background:var(--parchment); border-radius:8px; padding:12px 14px; margin-bottom:16px;">
        <div style="font-size:10.5px; text-transform:uppercase; letter-spacing:.06em; color:var(--gray); margin-bottom:3px;">¿Qué sigue?</div>
        <div style="font-size:13px; color:var(--ink);">${escapeHTML(estado.siguiente)}</div>
      </div>` : ''}

      ${(()=>{ const aud = proximaAudiencia(k); return aud ? `<div style="background:var(--amber-bg); border:1px solid var(--brass-dim); border-radius:8px; padding:12px 14px; margin-bottom:16px;">
        <div style="font-size:10.5px; text-transform:uppercase; letter-spacing:.06em; color:#6b4d18; margin-bottom:3px;">&#128197; Tienes una audiencia programada</div>
        <div style="font-size:15px; font-weight:700; color:var(--ink);">${fmtDate(aud.fecha)}${aud.hora ? ' a las '+escapeHTML(aud.hora)+' hrs' : ''}</div>
        <div style="font-size:12.5px; color:#6b4d18; margin-top:2px;">${escapeHTML(aud.label)}</div>
      </div>` : ''; })()}

      ${(()=>{ const pago = proximoPago(k); return pago ? `<div style="background:var(--green-bg); border:1px solid #bcd9c8; border-radius:8px; padding:12px 14px; margin-bottom:16px;">
        <div style="font-size:10.5px; text-transform:uppercase; letter-spacing:.06em; color:var(--green); margin-bottom:3px;">&#128176; Tienes un pago programado</div>
        <div style="font-size:15px; font-weight:700; color:var(--ink);">${fmtDate(pago.fecha)}</div>
        <div style="font-size:12.5px; color:var(--green); margin-top:2px;">${pago.monto!=null ? fmtMoney(pago.monto) : 'Monto por confirmar con tu abogado(a)'}</div>
      </div>` : ''; })()}

      ${conv ? (()=>{
        const monto = montoConvenio(k);
        const pagos = meta.pagos || [];
        const pagados = pagos.filter(p=>p.cobrado);
        return `<div style="background:var(--green-bg); border-radius:8px; padding:12px 14px; margin-bottom:16px;">
          <div style="font-size:10.5px; text-transform:uppercase; letter-spacing:.06em; color:var(--green); margin-bottom:5px;">Convenio — monto total</div>
          ${monto!=null ? `<div style="font-size:14px; color:var(--ink); font-weight:700;">${fmtMoney(monto)}</div>` : ''}
          ${pagados.length ? `<div style="font-size:12.5px; color:var(--ink); margin-top:4px;">✓ Ya se recibió el pago del ${pagados.map(p=>fmtDate(p.fecha_cobro||p.fecha)).join(', ')}.</div>` : ''}
        </div>`;
      })() : ''}

      <div style="font-size:10.5px; text-transform:uppercase; letter-spacing:.06em; color:var(--gray); margin-bottom:6px;">Lo que ya se hizo en tu caso</div>
      <div class="status-timeline">${steps}</div>
    </div>
  </div>
  <div class="notice" style="text-align:left;">Si tienes alguna duda que no quede clara aquí, comunícate directamente con tu abogado/a del despacho.</div>
  `;
}

function clientTimeline(k){
  const meta = getMeta(k.id);
  const stages = [{label:'Se registró tu despido', done:true, date:k.fecha_baja}];
  let algunaEtapaManual = false;
  ETAPAS_DEF.forEach(def=>{
    if(meta.etapas[def.key] && meta.etapas[def.key].fecha){
      algunaEtapaManual = true;
      stages.push({label: ETAPA_CLIENTE_LABEL[def.key] || def.label, done:true, date: meta.etapas[def.key].fecha, hora: def.conHora ? (meta.etapas[def.key].hora || null) : null});
    }
  });
  if(!algunaEtapaManual){
    // usar lo que ya se pueda inferir de los datos importados
    if(k.fecha_inicio_conciliacion) stages.push({label:'Se inició el trámite de conciliación con la empresa', done:true, date:k.fecha_inicio_conciliacion});
    if(k.fecha_constancia) stages.push({label:'No se llegó a un acuerdo con la empresa; se procede a demandar', done:true, date:k.fecha_constancia});
    if(caseStage(k)==='juicio') stages.push({label:'Se presentó tu demanda ante el Tribunal', done:true, date:null});
    if(caseStage(k)==='pagado') stages.push({label:'Se recibió el pago del convenio', done:true, date:null});
  }
  return stages.map(s=>`
    <div class="tl-item done">
      <div class="tl-dot">&#10003;</div>
      <div class="tl-text"><div class="t">${escapeHTML(s.label)}</div>${s.date?`<div class="d">${fmtDate(s.date)}${s.hora?' a las '+escapeHTML(s.hora)+' hrs':''}</div>`:''}</div>
    </div>`).join("");
}

// ---------------------------------------------------------------
// Inicio
// ---------------------------------------------------------------
async function init(){
  try{
    const data = await api('GET', 'auth_me.php');
    if(data.user){
      CSRF_TOKEN = data.csrf;
      if(data.user.debe_cambiar_password){
        PENDING_USER = {id:data.user.id, name:data.user.nombre, email:data.user.email, role:mapRol(data.user.rol)};
        GATE_MODE = 'change_password';
      } else {
        CURRENT_USER = {id:data.user.id, name:data.user.nombre, email:data.user.email, role:mapRol(data.user.rol)};
        await refreshBootstrap();
        await loadPlantillaDocx();
        iniciarPolling();
      }
    }
  }catch(e){
    /* no hay sesión activa: se queda en la pantalla de acceso */
    if(CURRENT_USER) console.error('init', e);
  }
  try{
    render();
  }catch(e){
    if(window.__mostrarErrorArranque) window.__mostrarErrorArranque('render: ' + (e && e.message) + ' ' + (e && e.stack || ''));
    return;
  }
  window.__appArranco = true;

  const googleParam = new URLSearchParams(location.search).get('google');
  if(googleParam){
    history.replaceState(null, '', location.pathname);
    if(googleParam === 'ok') alert('Tu cuenta de Google Calendar quedó conectada.');
    else if(googleParam === 'error_denegado') alert('Cancelaste el acceso a Google Calendar — no se conectó nada.');
    else alert('No se pudo conectar con Google Calendar. Intenta de nuevo.');
  }

  // Se abrió la app desde una notificación push (ver sw.js) — abre directo
  // esa conversación en vez de dejar al usuario en la pantalla general.
  const abrirParam = new URLSearchParams(location.search).get('abrir');
  if(abrirParam){
    history.replaceState(null, '', location.pathname);
    abrirConversacionDesdeNotificacion(abrirParam);
  }

  // Igual, pero para el push de "pregunta nueva del supervisor" (10 nov
  // 2026) -- lleva directo a "Preguntas al abogado" y enfoca esa pregunta.
  const preguntaParam = new URLSearchParams(location.search).get('pregunta');
  if(preguntaParam){
    history.replaceState(null, '', location.pathname);
    abrirPreguntaDesdeNotificacion(preguntaParam);
  }

  // Push de "evento de calendario por confirmar" (ver
  // cron_leer_google_calendar.php, 11 nov 2026) -- lleva directo a
  // "Preguntas al abogado", donde vive el panel de sugerencias.
  const pregCalParam = new URLSearchParams(location.search).get('pregunta_calendario');
  if(pregCalParam){
    history.replaceState(null, '', location.pathname);
    if(CURRENT_USER && CURRENT_USER.role !== 'cliente'){ VIEW = 'preguntas_abogado'; render(); }
  }

  // Push de "posible irregularidad detectada" (ver
  // cron_qa_irregularidades.php, 12 nov 2026) -- lleva directo a
  // "Preguntas al abogado", donde vive el panel nuevo.
  // Push de "conversación del bot con error grave" (ver
  // cron_revisar_conversaciones_bot.php, 14 nov 2026) -- lleva a Equipo.
  if(new URLSearchParams(location.search).get('revision_bot')){
    history.replaceState(null, '', location.pathname);
    if(CURRENT_USER && CURRENT_USER.role === 'Administrador'){ VIEW = 'equipo'; render(); }
  }

  // Push de "Acuerdos del día" (cron_acuerdos_del_dia.php, 1 dic 2026): Tablero con el panel de ayer.
  if(new URLSearchParams(location.search).get('acuerdos')){
    history.replaceState(null, '', location.pathname);
    if(CURRENT_USER && CURRENT_USER.role !== 'cliente'){
      VIEW = 'tablero'; await loadAcuerdosDia('ayer'); render();
      setTimeout(()=>{ const p = document.getElementById('acuerdosDiaPanel'); if(p) p.scrollIntoView({behavior:'smooth'}); }, 300);
    }
  }

  // Push de "Términos por desahogar" (cron_terminos_avisos.php, 28 nov 2026).
  if(new URLSearchParams(location.search).get('terminos')){
    history.replaceState(null, '', location.pathname);
    if(CURRENT_USER && CURRENT_USER.role !== 'cliente'){ VIEW = 'terminos'; render(); }
  }

  // Push de asignación de socios (6-dic-2026): ?expediente=ID abre ese expediente.
  const expedienteParam = new URLSearchParams(location.search).get('expediente');
  if(expedienteParam){
    history.replaceState(null, '', location.pathname);
    if(CURRENT_USER && CURRENT_USER.role !== 'cliente') abrirExpedienteDesdeNotificacion(expedienteParam);
  }

  const irregularidadParam = new URLSearchParams(location.search).get('irregularidad');
  if(irregularidadParam){
    history.replaceState(null, '', location.pathname);
    if(CURRENT_USER && CURRENT_USER.role !== 'cliente'){ VIEW = 'preguntas_abogado'; render(); }
  }
}
function abrirExpedienteDesdeNotificacion(id){
  const c = findCase(parseInt(id, 10));
  if(!c){ alert('Ese expediente no está en tu lista (puede que ya no lo tengas asignado).'); return; }
  VIEW = 'expedientes'; MODAL_TAB = 'editar'; render(); openModal(c);
}

init();

// La app ya estaba abierta en una pestaña y le dieron clic a una
// notificación push — sw.js le avisa por mensaje para abrir esa
// conversación ahí mismo, sin recargar ni abrir una pestaña nueva.
if('serviceWorker' in navigator){
  navigator.serviceWorker.addEventListener('message', (event)=>{
    if(event.data && event.data.type === 'abrir-conversacion' && event.data.url){
      const urlNotificacion = new URL(event.data.url, location.origin);
      const telefono = urlNotificacion.searchParams.get('abrir');
      const preguntaId = urlNotificacion.searchParams.get('pregunta');
      if(telefono) abrirConversacionDesdeNotificacion(telefono);
      if(preguntaId) abrirPreguntaDesdeNotificacion(preguntaId);
      const expedienteId = urlNotificacion.searchParams.get('expediente');
      if(expedienteId) abrirExpedienteDesdeNotificacion(expedienteId);
    }
  });
}

// Dictado por voz genérico (11 nov 2026, ver dictadoBotonHTML()) -- un
// solo listener delegado para CUALQUIER botón "🎤 Dictar" del sistema, sin
// importar en qué modal/pestaña se pinte ni cuántas veces se vuelva a
// renderizar esa vista. Reconocimiento de voz nativo del navegador (Web
// Speech API), gratis y sin mandar nada a ningún servidor de
// transcripción.
document.addEventListener('click', (ev)=>{
  const btn = ev.target.closest('.btn-dictar');
  if(!btn) return;
  ev.stopPropagation();
  const textarea = document.getElementById(btn.dataset.dictarTarget);
  if(!textarea) return;
  if(btn.dataset.grabando === '1'){ if(window.__dictadoActivo) window.__dictadoActivo.stop(); return; }
  if(window.__dictadoActivo) window.__dictadoActivo.stop(); // solo un dictado activo a la vez

  const Reconocedor = window.SpeechRecognition || window.webkitSpeechRecognition;
  const recog = new Reconocedor();
  recog.lang = 'es-MX';
  recog.interimResults = false;
  recog.continuous = true;
  const textoBase = textarea.value;
  recog.onresult = (ev2)=>{
    let textoNuevo = '';
    for(let i = ev2.resultIndex; i < ev2.results.length; i++) textoNuevo += ev2.results[i][0].transcript;
    textarea.value = (textoBase + ' ' + textoNuevo).trim();
  };
  recog.onerror = ()=>{ alert('No se pudo escuchar — revisa que le diste permiso de micrófono al navegador.'); };
  recog.onend = ()=>{ btn.dataset.grabando = '0'; btn.textContent = '🎤 Dictar'; window.__dictadoActivo = null; };
  window.__dictadoActivo = recog;
  btn.dataset.grabando = '1';
  btn.textContent = '⏹️ Detener';
  recog.start();
});

