<?php
declare(strict_types=1);

// Lógica compartida para procesar un mensaje entrante de WhatsApp (llamar a
// la IA, decidir si es lead, contestar). La usan tanto whatsapp_webhook.php
// (Meta llamando directo) como whatsapp_relay.php (cuando Meta llama a
// través de un puente externo porque el hosting bloquea la conexión
// directa — ver docs/DEPLOY_CPANEL.md).

require_once __DIR__ . '/whatsapp_helpers.php';
require_once __DIR__ . '/ia_helpers.php';
require_once __DIR__ . '/prospectos_helpers.php';
require_once __DIR__ . '/push_helpers.php';
if (is_file(__DIR__ . '/bot_alarma_helpers.php')) {
    require_once __DIR__ . '/bot_alarma_helpers.php';
}
require_once __DIR__ . '/citas_helpers.php';
require_once __DIR__ . '/soporte_tecnico_helpers.php';

// Protege contra un número que abuse del bot (spam, pruebas, troleo) y
// dispare el gasto de IA sin control — 30 mensajes entrantes en 24 horas
// es generoso para cualquier conversación real (hasta un caso complicado
// de despido rara vez pasa de 15-20 mensajes del cliente), pero corta a
// alguien mandando decenas de mensajes seguidos sin sentido.
const WHATSAPP_LIMITE_ACTIVO = false;
const WHATSAPP_LIMITE_MENSAJES_DIA = 30;
const WHATSAPP_AVISO_LIMITE = 'Para revisar tu caso a fondo, el Lic. Rubén Buerhend te da una asesoría telefónica de 1 hora por $499 (te llama a este mismo número). Si te interesa, contéstame HORARIOS y te paso los disponibles.';

// Cuántos segundos esperar, antes de llamar a la IA, a ver si el mismo
// número manda más mensajes seguidos (muy común en WhatsApp: la gente
// parte una idea en varias burbujas cortas -- "10", "20 dias", "si señor"
// -- en vez de un solo párrafo). Sin esto, cada burbuja disparaba su
// propia llamada completa a la IA y el cliente recibía una respuesta
// distinta por cada una -- se detectó en producción a un cliente que
// mandó su explicación en 6 mensajes seguidos y el bot le contestó 6
// veces, con textos distintos entre sí (6x el gasto de IA para un solo
// intercambio real). Ver el bloque "espera para agrupar" más abajo.
// Subido de 8 a 18 segundos -- bug real detectado en producción: alguien
// preguntó el precio de la asesoría y, unos segundos después (más de 8,
// menos de 18), mandó su nombre en una burbuja aparte ("Mi nombre es
// Kevin Rojas") -- como pasaron más de 8 segundos, la primera burbuja ya
// se había alcanzado a contestar sola, y la segunda generó una SEGUNDA
// respuesta casi idéntica (repitiendo el precio) antes de que llegara la
// tercera, ya correcta, que sí agrupaba ambos mensajes. Subido de 18 a
// 30 segundos (oct-2026, decisión del despacho): entre más burbujas
// sueltas del cliente se agrupen en una sola llamada, menos se paga de
// IA y de WhatsApp (cada burbuja de respuesta es ahora un mensaje de
// servicio facturable aparte, ver REGLA DURA del documento
// membretado) -- el único costo es que el bot tarda un poco más en
// empezar a contestar, lo cual el despacho prefiere sobre el gasto
// extra. Sigue dejando margen de sobra contra el límite de 200s del
// script (set_time_limit en whatsapp_relay.php/whatsapp_webhook.php).
const WHATSAPP_ESPERA_AGRUPAR_SEGUNDOS = 30;

// Horario en que el bot CONTESTA (2-dic-2026): 7:00 am a 12:00 de la noche, ver bot_contesta_ahora().
// (Antes: 8:00-19:00.)
// Domingo tiene el mismo horario que el resto de la semana — cerrarlo
// perdía leads que escriben en fin de semana sin necesidad, ya que la IA no
// depende de que haya un humano despierto para contestar bien. Fuera de
// este horario (noche/madrugada) no se contesta como si alguien estuviera
// despierto a las 3am — se manda un aviso de "fuera de horario" genérico,
// igual que cualquier negocio, en vez de simular presencia en tiempo real.
// dentro_de_horario_atencion() vive en whatsapp_helpers.php (único punto de
// verdad, también lo usan los crons de seguimiento).
const WHATSAPP_MENSAJE_FUERA_HORARIO = 'Gracias por escribir a Expertos Laborales Abogados. Te recordamos que nuestro horario de atención es de 7:00 am a 12:00 de la noche — en cuanto abramos, con gusto te contestamos.';
// Texto anterior (hasta el 2-dic-2026): se sigue reconociendo para no confundir avisos viejos con respuestas reales.
const WHATSAPP_MENSAJE_FUERA_HORARIO_VIEJO = 'Gracias por escribir a Expertos Laborales Abogados. Te recordamos que nuestro horario de atención es de 8:00 am a 7:00 pm — en cuanto uno de nuestros abogados pueda, con gusto te contestamos.';

// Manda el aviso de "fuera de horario" si corresponde (una sola vez cada
// 6h por número) y devuelve true si el llamador debe cortar aquí sin
// seguir procesando -- true tanto si se acaba de mandar el aviso como si
// ya se había mandado hace poco. Compartida entre el flujo de texto y el
// de archivos para que ambos respeten exactamente el mismo criterio.
function whatsapp_avisar_fuera_horario_si_aplica(PDO $pdo, string $telefono): bool
{
    if (bot_contesta_ahora()) {
        return false;
    }
    // Candado por teléfono (GET_LOCK de MySQL): bug real (13-nov-2026) --
    // cuando el cliente manda 2-3 burbujas seguidas fuera de horario, cada
    // webhook revisaba al mismo tiempo "¿ya se le avisó?", ninguno veía el
    // aviso del otro, y el cliente recibía el mismo aviso 2-3 veces en el
    // mismo segundo. Con el candado, solo uno revisa+registra a la vez; el
    // aviso se registra ANTES de mandarse para que el siguiente ya lo vea.
    $lockKey = 'aviso_fh_' . $telefono;
    $stmtLock = $pdo->prepare('SELECT GET_LOCK(:k, 10)');
    $stmtLock->execute([':k' => $lockKey]);
    try {
        $stmt = $pdo->prepare(
            "SELECT TIMESTAMPDIFF(SECOND, creado_en, NOW()) AS seg FROM whatsapp_conversaciones
             WHERE telefono = :t AND direccion = 'saliente' AND texto = :texto
             ORDER BY id DESC LIMIT 1"
        );
        $stmt->execute([':t' => $telefono, ':texto' => WHATSAPP_MENSAJE_FUERA_HORARIO]);
        $ultimoAviso = $stmt->fetch();
        $yaAvisado = $ultimoAviso && (int)$ultimoAviso['seg'] < 6 * 3600;
        if (!$yaAvisado) {
            $stmt = $pdo->prepare(
                "INSERT INTO whatsapp_conversaciones (telefono, direccion, texto, respondido_por) VALUES (:t, 'saliente', :texto, 'ia')"
            );
            $stmt->execute([':t' => $telefono, ':texto' => WHATSAPP_MENSAJE_FUERA_HORARIO]);
        }
    } finally {
        $pdo->prepare('SELECT RELEASE_LOCK(:k)')->execute([':k' => $lockKey]);
    }
    if (!$yaAvisado) {
        whatsapp_enviar($telefono, WHATSAPP_MENSAJE_FUERA_HORARIO);
    }
    return true;
}

// Tipos de mensaje de WhatsApp CON archivo adjunto que sí guardamos, para
// que un abogado los revise (típicamente un comprobante de pago) -- audio,
// video, stickers y ubicación quedan fuera de alcance por ahora y caen en
// el aviso genérico de "no puedo leer esto" más abajo.
const WHATSAPP_TIPOS_MEDIA_SOPORTADOS = ['image', 'document'];

function whatsapp_extension_por_mime(string $mime): string
{
    $mapa = [
        'image/jpeg' => 'jpg', 'image/png' => 'png', 'image/webp' => 'webp',
        'application/pdf' => 'pdf',
    ];
    return $mapa[$mime] ?? 'bin';
}

// Un cliente mandó una imagen o documento -- antes esto se perdía por
// completo: el bot solo contestaba "no puedo leer esto" y el archivo
// nunca quedaba guardado en ningún lado. Se detectó en producción con un
// cliente que insistía en haber mandado el comprobante de un pago y nadie
// del despacho pudo verlo nunca, porque de verdad no se guardaba nada.
// Ahora se descarga de los servidores de Meta y se guarda siempre para
// que un abogado lo pueda revisar desde Conversaciones/Prospectos.
//
// Un comprobante de pago nunca se le manda a la IA para que decida sola
// -- eso siempre lo revisa un humano con cuidado (si hay un pago
// pendiente de cobrar de por medio, o el propio caption ya se parece a un
// reclamo -- ver whatsapp_texto_parece_reclamo, más abajo). Cualquier
// OTRO archivo (contrato, recibo de nómina, acta) sí se le manda a la IA
// como imagen/PDF para que siga la conversación con su contenido en vez
// de solo guardarlo -- antes se guardaba pero nadie llegaba a revisarlo a
// tiempo, así que en la práctica quedaba sin leer.
function procesar_media_entrante(PDO $pdo, string $telefono, array $msg, string $tipo, ?string $nombrePerfil): void
{
    $messageId = (string)($msg['id'] ?? '');
    $mediaInfo = $msg[$tipo] ?? [];
    $mediaId = (string)($mediaInfo['id'] ?? '');
    $caption = trim((string)($mediaInfo['caption'] ?? ''));
    $nombreArchivo = trim((string)($mediaInfo['filename'] ?? ''));
    $textoPlaceholder = $caption !== ''
        ? $caption
        : ($tipo === 'image' ? '(imagen adjunta)' : '(documento adjunto' . ($nombreArchivo !== '' ? ': ' . $nombreArchivo : '') . ')');

    $idPropio = null;
    if ($messageId !== '') {
        try {
            $stmt = $pdo->prepare(
                "INSERT INTO whatsapp_conversaciones (telefono, direccion, texto, respondido_por, whatsapp_message_id) VALUES (:t, 'entrante', :texto, 'ia', :mid)"
            );
            $stmt->execute([':t' => $telefono, ':texto' => $textoPlaceholder, ':mid' => $messageId]);
            $idPropio = (int)$pdo->lastInsertId();
        } catch (\PDOException $e) {
            if ($e->getCode() === '23000') {
                return; // Reintento de Meta del mismo archivo -- ya se guardó antes.
            }
            throw $e;
        }
    } else {
        $stmt = $pdo->prepare(
            "INSERT INTO whatsapp_conversaciones (telefono, direccion, texto, respondido_por) VALUES (:t, 'entrante', :texto, 'ia')"
        );
        $stmt->execute([':t' => $telefono, ':texto' => $textoPlaceholder]);
        $idPropio = (int)$pdo->lastInsertId();
    }

    if ($mediaId === '') {
        // No debería pasar con un mensaje real de Meta -- se registra el
        // payload completo para poder diagnosticarlo si vuelve a ocurrir.
        file_put_contents(__DIR__ . '/whatsapp_send_debug.log', date('c')
            . ' | [media_sin_id] tel=' . $telefono . ' | ' . json_encode($msg, JSON_UNESCAPED_UNICODE) . "\n", FILE_APPEND);
        whatsapp_enviar($telefono, 'Recibí tu archivo, pero hubo un problema técnico leyéndolo — ¿me lo puedes volver a mandar, por favor?');
        ia_registrar_prospecto_atorado($pdo, $telefono, ['tipo' => 'reclamo', 'estado' => '', 'nombre' => '', 'resumen' => ''], 'Mandó un archivo (' . $tipo . ') pero hubo un error técnico leyéndolo -- pedirle que lo reenvíe o resolverlo directo con la persona.', $nombrePerfil);
        return;
    }

    $descarga = whatsapp_descargar_media($mediaId);
    if ($descarga === null) {
        whatsapp_enviar($telefono, 'Recibí tu archivo, pero hubo un problema técnico descargándolo de nuestro lado. Un abogado del despacho te va a contactar directo por esto.');
        ia_registrar_prospecto_atorado($pdo, $telefono, ['tipo' => 'reclamo', 'estado' => '', 'nombre' => '', 'resumen' => ''], 'Mandó un archivo (' . $tipo . ') pero hubo un error técnico al descargarlo -- pedirle que lo reenvíe o resolverlo directo con la persona.', $nombrePerfil);
        return;
    }

    $ext = whatsapp_extension_por_mime($descarga['mime_type']);
    $carpetaTelefono = preg_replace('/[^0-9A-Za-z]/', '', $telefono) ?: 'sin_numero';
    $dirCarpeta = __DIR__ . '/../data/whatsapp_media/' . $carpetaTelefono;
    if (!is_dir($dirCarpeta)) {
        @mkdir($dirCarpeta, 0755, true);
    }
    $nombreDisco = $idPropio . '.' . $ext;
    file_put_contents($dirCarpeta . '/' . $nombreDisco, $descarga['bytes']);
    $rutaRelativa = $carpetaTelefono . '/' . $nombreDisco;

    $stmt = $pdo->prepare('UPDATE whatsapp_conversaciones SET media_ruta = :ruta, media_mime = :mime WHERE id = :id');
    $stmt->execute([':ruta' => $rutaRelativa, ':mime' => $descarga['mime_type'], ':id' => $idPropio]);

    // ¿Hay algún pago pendiente de cobrar para este número? Es una señal
    // de contexto fuerte de que este archivo es probablemente un
    // comprobante de pago (lo urgente de verdad) y no solo un documento
    // cualquiera.
    $stmt = $pdo->prepare("SELECT id FROM citas_asesoria WHERE telefono = :t AND estado = 'pendiente_pago' LIMIT 1");
    $stmt->execute([':t' => $telefono]);
    $tienePagoPendiente = (bool)$stmt->fetch();

    // Además del pago pendiente, el propio caption puede ya ser un
    // reclamo (mismo criterio que para un mensaje de texto normal -- ver
    // whatsapp_texto_parece_reclamo) -- ej. "aquí está mi comprobante, YA
    // PAGUÉ y nadie me contesta". El Lic. Buerhend solo necesita
    // enterarse de los archivos que de verdad son parte de un reclamo, no
    // de cualquier foto o documento que le manden.
    $captionPareceReclamo = $caption !== '' && whatsapp_texto_parece_reclamo($caption);

    // Un archivo con contexto de pago/reclamo nunca se manda a la IA --
    // eso se queda como decisión de un humano siempre. Aquí sí puede
    // llegar más de un archivo en ráfaga (cada uno en su propia llamada al
    // webhook, sin "espera para agrupar"), así que sin este freno el mismo
    // aviso se mandaba una vez por archivo -- se detectó en producción a
    // alguien mandando 6 documentos y recibiendo "Recibí tu documento..."
    // 5 veces seguidas, lo más robótico que hay. Se evita mandando el
    // aviso solo si no se le mandó ya ese mismo texto en el último minuto.
    $ventanaAvisoArchivo = date('Y-m-d H:i:s', time() - 60);

    if ($tienePagoPendiente || $captionPareceReclamo) {
        $textoAviso = 'Recibí tu archivo — un abogado del despacho lo va a revisar directamente contigo. 🙏';
        $stmtChk = $pdo->prepare(
            "SELECT 1 FROM whatsapp_conversaciones WHERE telefono = :t AND direccion = 'saliente' AND texto = :texto AND creado_en >= :desde ORDER BY id DESC LIMIT 1"
        );
        $stmtChk->execute([':t' => $telefono, ':texto' => $textoAviso, ':desde' => $ventanaAvisoArchivo]);
        if (!$stmtChk->fetch()) {
            whatsapp_enviar($telefono, $textoAviso);
            $motivo = $tienePagoPendiente
                ? 'con un pago de asesoría pendiente de cobrar -- probable comprobante'
                : 'con un caption que se parece a un reclamo';
            ia_registrar_prospecto_atorado($pdo, $telefono, ['tipo' => 'reclamo', 'estado' => '', 'nombre' => '', 'resumen' => ''], 'Mandó un archivo (' . $tipo . ') ' . $motivo . ' -- revisarlo en Conversaciones (WhatsApp) o Prospectos.', $nombrePerfil);
        }
        return;
    }

    // Sin contexto de pago/reclamo: en vez del aviso genérico de "lo
    // revisaremos" (que en la práctica nadie llegaba a revisar -- no hay
    // tiempo de entrar a ver cada documento uno por uno), el archivo se le
    // manda a la IA como parte normal de la conversación, igual que un
    // mensaje de texto -- mismos filtros (bloqueado, bot pausado, horario)
    // y misma espera para agrupar (ver ia_generar_y_responder), para que
    // varios archivos seguidos se contesten una sola vez con todos juntos
    // en contexto, no uno por uno.
    $stmtBloqueadoMedia = $pdo->prepare('SELECT 1 FROM numeros_bloqueados WHERE telefono = :t');
    $stmtBloqueadoMedia->execute([':t' => $telefono]);
    if ($stmtBloqueadoMedia->fetchColumn()) {
        return;
    }
    $stmtProspectoMedia = $pdo->prepare('SELECT pausado_bot FROM prospectos WHERE telefono = :t LIMIT 1');
    $stmtProspectoMedia->execute([':t' => $telefono]);
    $prospectoMedia = $stmtProspectoMedia->fetch();
    if ($prospectoMedia && (int)$prospectoMedia['pausado_bot'] === 1) {
        return;
    }
    if (whatsapp_avisar_fuera_horario_si_aplica($pdo, $telefono)) {
        return;
    }

    ia_generar_y_responder($pdo, $telefono, $messageId, $idPropio);
}

// Límites de tamaño para mandarle un archivo a la API de Claude como
// imagen/documento -- más grande que esto y se omite el archivo (se queda
// solo el texto/placeholder de la fila, degradando con calma en vez de
// fallar la llamada completa). Bastante por debajo de los límites reales
// de la API (esos son más generosos) -- el margen es a propósito, para no
// quedar pegados justo en el límite con el peso real del payload JSON
// completo (historial + imagen en base64 + prompt + tools).
const IA_MEDIA_MAX_BYTES_IMAGEN = 5 * 1024 * 1024;
const IA_MEDIA_MAX_BYTES_DOCUMENTO = 25 * 1024 * 1024;

// Convierte una fila de whatsapp_conversaciones en los bloques de
// contenido que espera la API de Claude -- normalmente un solo bloque de
// texto, pero si la fila tiene un archivo adjunto (media_ruta/media_mime,
// ver procesar_media_entrante) y es un tipo que Claude puede leer
// (imagen, o PDF como documento), se le agrega el archivo real como
// bloque aparte para que la IA vea su contenido, no solo el nombre. Otros
// tipos de archivo (Word, Excel, etc.) o archivos que ya no se
// encuentran en disco se quedan solo con el texto -- degradación
// silenciosa, no un error.
function ia_bloques_desde_fila(array $fila, string $modoArchivo = 'leer'): array
{
    $bloques = [];
    $texto = (string)($fila['texto'] ?? '');
    if ($texto !== '') {
        $bloques[] = ['type' => 'text', 'text' => $texto];
    }

    $mediaRuta = (string)($fila['media_ruta'] ?? '');
    $mediaMime = (string)($fila['media_mime'] ?? '');
    // (14-dic-2026, OK del Lic.) Archivos que ya no se le mandan a la IA: ver
    // ia_mensajes_desde_historial(). Solo va una nota de texto en su lugar.
    if ($modoArchivo === 'anterior' && $mediaRuta !== '') {
        $bloques[] = ['type' => 'text', 'text' => '(Archivo recibido antes; ya lo tomaste en cuenta en tu respuesta de ese momento.)'];
        $mediaRuta = '';
    } elseif ($modoArchivo === 'tope' && $mediaRuta !== '') {
        $bloques[] = ['type' => 'text', 'text' => IA_AVISO_TOPE_ARCHIVOS];
        $mediaRuta = '';
    }
    if ($mediaRuta !== '' && $mediaMime !== '') {
        $esImagen = str_starts_with($mediaMime, 'image/');
        $esPdf = $mediaMime === 'application/pdf';
        if ($esImagen || $esPdf) {
            $rutaCompleta = __DIR__ . '/../data/whatsapp_media/' . $mediaRuta;
            $tamano = is_file($rutaCompleta) ? filesize($rutaCompleta) : false;
            $limite = $esPdf ? IA_MEDIA_MAX_BYTES_DOCUMENTO : IA_MEDIA_MAX_BYTES_IMAGEN;
            if ($tamano !== false && $tamano > 0 && $tamano <= $limite) {
                $datos = base64_encode((string)file_get_contents($rutaCompleta));
                $bloques[] = [
                    'type' => $esPdf ? 'document' : 'image',
                    'source' => ['type' => 'base64', 'media_type' => $mediaMime, 'data' => $datos],
                ];
            }
        }
    }

    if (!$bloques) {
        $bloques[] = ['type' => 'text', 'text' => '(mensaje vacío)'];
    }
    return $bloques;
}

// Cuántos mensajes de la plática recibe la IA. Antes: siempre los últimos 20,
// así que en pláticas largas la ventana se recorría UNO por mensaje y la plática
// nunca se reutilizaba en caché. (13-dic-2026, OK del Lic.) Con
// IA_CACHE_PLATICA_ACTIVO la ventana se recorre de 10 en 10: la IA ve entre 20 y
// 29 mensajes (nunca menos que antes) y el inicio no cambia durante 10 mensajes.
function whatsapp_ventana_inicio(int $total): int
{
    if ($total <= 20) return 0;
    return ($total - 20) - (($total - 20) % 10);
}

// Historial para la IA, del más viejo al más nuevo. $hastaId: solo hasta ese id y
// $ventanaEstable: forzar la ventana nueva (las dos, para la página de prueba).
function whatsapp_historial_para_ia(PDO $pdo, string $telefono, string $columnas, ?int $hastaId = null, ?bool $ventanaEstable = null): array
{
    $filtroId = $hastaId !== null ? ' AND id <= ' . (int)$hastaId : '';
    $limite = 20;
    $ventanaEstable = $ventanaEstable ?? (defined('IA_CACHE_PLATICA_ACTIVO') && IA_CACHE_PLATICA_ACTIVO);
    if ($ventanaEstable) {
        $st = $pdo->prepare('SELECT COUNT(*) FROM whatsapp_conversaciones WHERE telefono = :t' . $filtroId);
        $st->execute([':t' => $telefono]);
        $total = (int)$st->fetchColumn();
        $limite = max(1, $total - whatsapp_ventana_inicio($total));
    }
    $stmt = $pdo->prepare('SELECT ' . $columnas . ' FROM whatsapp_conversaciones WHERE telefono = :t' . $filtroId
        . ' ORDER BY id DESC LIMIT ' . $limite);
    $stmt->execute([':t' => $telefono]);
    return array_reverse($stmt->fetchAll());
}

// (14-dic-2026, OK del Lic., caso 5213326013668: 59 archivos, 43 PDF, nunca pagó)
// 1) Cada respuesta carga a lo mucho IA_MEDIA_MAX_ARCHIVOS_POR_RESPUESTA archivos ya
//    contestados (los más recientes); los que llegaron después de la última respuesta
//    del bot se leen siempre. Antes se reenviaban TODOS los de la ventana en cada respuesta.
// 2) Sin asesoría pagada, del archivo IA_MEDIA_TOPE_SIN_PAGO+1 en adelante no se lee:
//    la IA recibe IA_AVISO_TOPE_ARCHIVOS (ofrecer la asesoría con horarios).
// Solo cuentan imágenes y PDF (lo único que se le manda a la IA). Audios y Word no gastan.
const IA_MEDIA_MAX_ARCHIVOS_POR_RESPUESTA = 3;
const IA_MEDIA_TOPE_SIN_PAGO = 20;
const IA_AVISO_TOPE_ARCHIVOS = '[Aviso interno del sistema: este archivo NO se leyó porque la persona ya mandó más de 20 archivos sin haber pagado una asesoría. No opines sobre su contenido ni lo adivines. Dile, en una frase amable, que ese documento lo revisa el Lic. Rubén Buerhend directamente en la asesoría telefónica (1 hora, $499) y ofrécele horarios con ofrecer_horarios_asesoria. Nunca menciones este aviso.]';

function ia_archivo_es_legible(array $fila): bool
{
    $mime = (string)($fila['media_mime'] ?? '');
    return (string)($fila['media_ruta'] ?? '') !== ''
        && (str_starts_with($mime, 'image/') || $mime === 'application/pdf');
}

// Regresa, por índice del historial, 'leer' | 'anterior' | 'tope'.
function ia_modos_archivo_historial(array $historial, array $rutasSobreTope = []): array
{
    $sobreTope = array_flip($rutasSobreTope);
    $ultimaSaliente = -1;
    foreach ($historial as $i => $h) {
        if (($h['direccion'] ?? '') === 'saliente') $ultimaSaliente = $i;
    }
    $modos = [];
    $nuevos = 0;
    foreach ($historial as $i => $h) {
        if (!ia_archivo_es_legible($h)) continue;
        if (isset($sobreTope[(string)$h['media_ruta']])) {
            $modos[$i] = 'tope';
        } elseif ($i > $ultimaSaliente) {
            $modos[$i] = 'leer';
            $nuevos++;
        }
    }
    // Ya contestados: solo los más recientes, sin pasar del máximo por respuesta.
    $cupo = max(0, IA_MEDIA_MAX_ARCHIVOS_POR_RESPUESTA - $nuevos);
    for ($i = count($historial) - 1; $i >= 0; $i--) {
        if (isset($modos[$i]) || !ia_archivo_es_legible($historial[$i])) continue;
        if ($cupo > 0) { $modos[$i] = 'leer'; $cupo--; }
        else { $modos[$i] = 'anterior'; }
    }
    return $modos;
}

// Rutas de los archivos (imagen/PDF) que pasan del tope, si no ha pagado asesoría.
function whatsapp_rutas_archivos_sobre_tope(PDO $pdo, string $telefono): array
{
    try {
        $st = $pdo->prepare("SELECT 1 FROM citas_asesoria WHERE telefono = :t AND estado = 'confirmada' LIMIT 1");
        $st->execute([':t' => $telefono]);
        if ($st->fetchColumn()) return [];
        $st = $pdo->prepare("SELECT media_ruta FROM whatsapp_conversaciones WHERE telefono = :t AND direccion = 'entrante'"
            . " AND media_ruta IS NOT NULL AND media_ruta <> '' AND (media_mime LIKE 'image/%' OR media_mime = 'application/pdf')"
            . ' ORDER BY id LIMIT 100000 OFFSET ' . (int)IA_MEDIA_TOPE_SIN_PAGO);
        $st->execute([':t' => $telefono]);
        $rutas = array_map('strval', $st->fetchAll(PDO::FETCH_COLUMN));
        if ($rutas) {
            file_put_contents(__DIR__ . '/ia_debug.log', date('c') . " | [tope_archivos] tel=$telefono sobre_tope=" . count($rutas) . "\n", FILE_APPEND);
        }
        return $rutas;
    } catch (\Throwable $e) {
        return [];
    }
}

// Convierte el historial de whatsapp_conversaciones (una fila por mensaje)
// al arreglo que espera la API de Claude, fusionando mensajes CONSECUTIVOS
// del mismo rol en un solo turno. Hace falta porque la API de Anthropic
// exige que los roles alternen entre "user" y "assistant" -- sin esto, un
// bloque de varios mensajes seguidos del cliente (ver la espera para
// agrupar en procesar_mensaje_entrante) llegaría como varios "user"
// consecutivos y la llamada fallaría.
function ia_mensajes_desde_historial(array $historial, array $rutasSobreTope = []): array
{
    $modos = ia_modos_archivo_historial($historial, $rutasSobreTope);
    $mensajes = [];
    foreach ($historial as $i => $h) {
        $role = $h['direccion'] === 'entrante' ? 'user' : 'assistant';
        $bloques = ia_bloques_desde_fila($h, $modos[$i] ?? 'leer');
        if ($mensajes && end($mensajes)['role'] === $role) {
            $ultimoIdx = count($mensajes) - 1;
            $mensajes[$ultimoIdx]['content'] = array_merge($mensajes[$ultimoIdx]['content'], $bloques);
        } else {
            $mensajes[] = ['role' => $role, 'content' => $bloques];
        }
    }
    return $mensajes;
}

function procesar_mensaje_entrante(PDO $pdo, array $msg, ?string $nombrePerfil): void
{
    $telefono = (string)($msg['from'] ?? '');
    if ($telefono === '') return;

    $tipoMensaje = (string)($msg['type'] ?? '');
    if (in_array($tipoMensaje, WHATSAPP_TIPOS_MEDIA_SOPORTADOS, true)) {
        procesar_media_entrante($pdo, $telefono, $msg, $tipoMensaje, $nombrePerfil);
        return;
    }
    if ($tipoMensaje !== 'text') {
        whatsapp_enviar($telefono, 'Por ahora solo puedo leer mensajes de texto, imágenes y documentos. Cuéntame tu duda escribiéndola, por favor.');
        return;
    }

    $texto = trim((string)($msg['text']['body'] ?? ''));
    if ($texto === '') return;

    // Deduplicación: Meta puede reintentar la entrega del mismo webhook si
    // no le respondemos a tiempo (el retraso natural + el indicador de
    // "escribiendo..." + la llamada a la IA pueden sumar varios segundos)
    // — sin esto, cada reintento procesaba el mensaje de nuevo: gastaba IA
    // de más y el cliente veía la misma respuesta repetida varias veces.
    // Se detecta con un índice único sobre el id real del mensaje que
    // manda Meta: si el INSERT choca porque ya existe, es un reintento
    // del mismo mensaje, no uno nuevo — se corta aquí, antes de gastar
    // nada de IA.
    $messageId = (string)($msg['id'] ?? '');
    $idPropio = null;
    if ($messageId !== '') {
        try {
            $stmt = $pdo->prepare(
                "INSERT INTO whatsapp_conversaciones (telefono, direccion, texto, respondido_por, whatsapp_message_id) VALUES (:t, 'entrante', :texto, 'ia', :mid)"
            );
            $stmt->execute([':t' => $telefono, ':texto' => $texto, ':mid' => $messageId]);
            $idPropio = (int)$pdo->lastInsertId();
        } catch (\PDOException $e) {
            if ($e->getCode() === '23000') {
                return;
            }
            throw $e;
        }
    } else {
        // Sin id (no debería pasar con un mensaje real de Meta, pero por
        // si acaso) — se aplica un dedup de respaldo por contenido: si el
        // mensaje entrante más reciente de este mismo teléfono, hace
        // segundos, tiene el texto EXACTO, es casi seguro un reintento
        // duplicado (nadie manda el mismo párrafo largo dos veces
        // seguidas en cuestión de segundos), no un mensaje nuevo.
        $chkDup = $pdo->prepare(
            "SELECT id FROM whatsapp_conversaciones WHERE telefono = :t AND direccion = 'entrante' AND texto = :texto AND creado_en >= :desde ORDER BY id DESC LIMIT 1"
        );
        $chkDup->execute([':t' => $telefono, ':texto' => $texto, ':desde' => date('Y-m-d H:i:s', time() - 30)]);
        if ($chkDup->fetch()) {
            return;
        }
        $stmt = $pdo->prepare(
            "INSERT INTO whatsapp_conversaciones (telefono, direccion, texto, respondido_por) VALUES (:t, 'entrante', :texto, 'ia')"
        );
        $stmt->execute([':t' => $telefono, ':texto' => $texto]);
        $idPropio = (int)$pdo->lastInsertId();
    }

    // Número bloqueado (ver numeros_bloquear.php) -- el mensaje ya quedó
    // guardado arriba para no perder el historial, pero el bot NUNCA le
    // contesta solo a un número bloqueado. Aun así SÍ se avisa al
    // despacho (igual que un reclamo) para no perder de vista el caso
    // por completo -- "bloqueado" es "ya no le contesto yo mismo", no
    // "ignóralo del todo". Esto va antes que cualquier otra lógica
    // (prospecto, horario de atención, IA) porque tiene que ganarles a
    // todas sin excepción.
    $stmtBloqueado = $pdo->prepare('SELECT 1 FROM numeros_bloqueados WHERE telefono = :t');
    $stmtBloqueado->execute([':t' => $telefono]);
    if ($stmtBloqueado->fetchColumn()) {
        ia_registrar_prospecto_atorado(
            $pdo, $telefono,
            ['tipo' => 'reclamo', 'estado' => '', 'nombre' => '', 'resumen' => ''],
            '🚫 Número bloqueado volvió a escribir: "' . mb_strimwidth($texto, 0, 150, '…') . '"',
            $nombrePerfil
        );
        return;
    }

    // Si ya hay un prospecto y el bot está pausado, un humano lleva el
    // caso: no autorespondemos, solo quedó guardado el mensaje para que
    // el abogado lo vea y conteste desde la vista Prospectos.
    $stmt = $pdo->prepare('SELECT pausado_bot, estatus, asignado_a, nombre, tipo FROM prospectos WHERE telefono = :t LIMIT 1');
    $stmt->execute([':t' => $telefono]);
    $prospecto = $stmt->fetch();

    // Cualquier prospecto con el bot pausado (un humano lo está llevando,
    // o ya no hay nada que el bot pueda seguir haciendo solo -- pago ya
    // confirmado y cita agendada, reclamo ya escalado, etc.) avisa en
    // CADA mensaje nuevo que escriba, sin importar el tipo -- es justo
    // cuando más hace falta que un humano se entere, porque el bot ya no
    // le va a contestar nada. Bug real detectado: antes solo avisaba
    // para tipo='despido' -- alguien con una asesoría YA PAGADA (bot
    // pausado desde ese momento) podía escribir de nuevo y quedarse sin
    // ninguna notificación, invisible hasta que alguien entrara a
    // revisar Prospectos por su cuenta. Los descartados no avisan: el
    // bot los sigue atendiendo solo. Mientras el bot SIGUE llevando el
    // flujo solo (pausado_bot=0, ej. una asesoría de pago que todavía no
    // se paga) no se avisa aquí -- sería ruido innecesario al celular;
    // si de verdad se atora, ya avisa aparte (ver
    // ia_registrar_prospecto_atorado).
    if ($prospecto && $prospecto['estatus'] !== 'descartado' && (int)$prospecto['pausado_bot'] === 1) {
        // Siempre al Administrador, aunque el prospecto ya tenga abogado
        // asignado -- pedido explícito del usuario: el abogado no debe
        // recibir estos, el Administrador coordina con él directamente.
        push_notificar_prospecto(
            $pdo,
            null,
            'Nuevo mensaje de ' . ($prospecto['nombre'] ?: $telefono),
            mb_strimwidth($texto, 0, 140, '…'),
            '/sistema/?abrir=' . urlencode($telefono)
        );
    }

    if ($prospecto && (int)$prospecto['pausado_bot'] === 1) {
        return;
    }

    if (whatsapp_avisar_fuera_horario_si_aplica($pdo, $telefono)) {
        return;
    }

    // Ventana móvil de 24 horas (no por día de calendario) — cuenta el
    // mensaje que se acaba de insertar arriba.
    $stmt = $pdo->prepare(
        "SELECT COUNT(*) AS n FROM whatsapp_conversaciones
         WHERE telefono = :t AND direccion = 'entrante' AND creado_en >= :desde"
    );
    $stmt->execute([':t' => $telefono, ':desde' => date('Y-m-d H:i:s', time() - 86400)]);
    $mensajesUltimas24h = (int)$stmt->fetch()['n'];
    // (29-nov-2026, revisión 1802) Si el mensaje es para apartar o pagar la
    // asesoría, se contesta aunque ya pasó el límite (hasta el doble, para
    // que no se gaste IA sin fin): el límite cortó una venta.
    // (6-dic-2026, decisión del Lic.: "quítale el límite porque se enfría la plática y el objetivo es vender")
    // El límite ya casi no servía: cron_reanudar_horario.php contestaba lo pendiente 10-25 min después.
    // Para volver a prenderlo: WHATSAPP_LIMITE_ACTIVO = true.
    $pasoLimite = WHATSAPP_LIMITE_ACTIVO
        && $mensajesUltimas24h > WHATSAPP_LIMITE_MENSAJES_DIA
        && !($mensajesUltimas24h <= WHATSAPP_LIMITE_MENSAJES_DIA * 2 && whatsapp_texto_es_de_agendar($texto));
    if ($pasoLimite) {
        // (6-dic-2026, decisión del Lic.) El aviso viejo prometía "un abogado te contacta" (nadie lo hacía) y se
        // perdía la venta (revisión 2521). Ahora ofrece la asesoría; "HORARIOS" pasa el límite (whatsapp_texto_es_de_agendar).
        $avisoLimite = WHATSAPP_AVISO_LIMITE;
        $stmtAviso = $pdo->prepare(
            "SELECT 1 FROM whatsapp_conversaciones WHERE telefono = :t AND direccion = 'saliente' AND texto = :x AND creado_en >= :desde LIMIT 1"
        );
        $stmtAviso->execute([':t' => $telefono, ':x' => $avisoLimite, ':desde' => date('Y-m-d H:i:s', time() - 86400)]);
        if (!$stmtAviso->fetchColumn()) {
            // Se avisa UNA sola vez en 24 h; los mensajes de después se
            // ignoran en silencio (no hace falta seguir gastando IA).
            whatsapp_enviar($telefono, $avisoLimite);
            $stmt = $pdo->prepare(
                "INSERT INTO whatsapp_conversaciones (telefono, direccion, texto, respondido_por) VALUES (:t, 'saliente', :texto, 'ia')"
            );
            $stmt->execute([':t' => $telefono, ':texto' => $avisoLimite]);
        }
        return;
    }

    // Si el cliente manda literalmente el mismo texto (no trivial) 3
    // veces seguidas, es señal de que el texto no le está funcionando —
    // seguir mandándolo a la IA solo repite la misma pregunta y gasta
    // saldo sin avanzar. En vez de insistir, se pasa directo a un humano.
    if (mb_strlen($texto) > 15) {
        $stmt = $pdo->prepare(
            "SELECT texto FROM whatsapp_conversaciones WHERE telefono = :t AND direccion = 'entrante' ORDER BY id DESC LIMIT 3"
        );
        $stmt->execute([':t' => $telefono]);
        $ultimosTresEntrantes = $stmt->fetchAll(PDO::FETCH_COLUMN);
        if (count($ultimosTresEntrantes) === 3 && count(array_unique($ultimosTresEntrantes)) === 1) {
            $mensajeAtorado = 'Veo que me escribiste lo mismo varias veces — para no hacerte perder más tiempo, mejor pido que un abogado del despacho te contacte directo y lo platiquen con calma. En breve te buscan. 🙏';
            whatsapp_enviar($telefono, $mensajeAtorado);
            $stmt = $pdo->prepare(
                "INSERT INTO whatsapp_conversaciones (telefono, direccion, texto, respondido_por) VALUES (:t, 'saliente', :texto, 'ia')"
            );
            $stmt->execute([':t' => $telefono, ':texto' => $mensajeAtorado]);
            guardar_prospecto($pdo, $telefono, $nombrePerfil, [
                'tipo' => 'reclamo',
                'estado' => '',
                'nombre' => '',
                'resumen' => 'Conversación atorada: el cliente repitió el mismo mensaje varias veces sin que el bot lograra avanzar con las preguntas de calificación — contactar directo por teléfono. Último mensaje: ' . mb_strimwidth($texto, 0, 200, '…'),
            ], true);
            if (!$prospecto) {
                push_notificar_prospecto($pdo, null, 'Conversación atorada — contactar directo', mb_strimwidth($texto, 0, 140, '…'), '/sistema/?abrir=' . urlencode($telefono));
            }
            return;
        }
    }

    // (5-dic-2026, decisión del Lic., contracargos) Respuesta a la constancia de la asesoría
    // ("¿Nos confirmas que recibiste tu asesoría? Responde SÍ o NO") o al aviso de "no contestó".
    // SÍ: se guarda (prueba para Mercado Pago) y se agradece. NO: se guarda, mensaje fijo, bot pausado y
    // aviso al abogado para que él lo resuelva antes de que vaya a su banco. Tras "no contestó" (puerta
    // cerrada) cualquier respuesta pasa al abogado: el bot no promete devolución ni reprogramación.
    $citaConst = citas_esperando_respuesta_constancia($pdo, $telefono);
    if ($citaConst) {
        $esNoContesto = !empty($citaConst['no_contesto_en']);
        $resp = $esNoContesto ? 'mensaje' : citas_clasificar_respuesta_constancia($texto);
        if ($resp !== null) {
            $pdo->prepare('UPDATE citas_asesoria SET constancia_respuesta = :r, constancia_respuesta_en = NOW(), constancia_respuesta_texto = :x WHERE id = :id')
                ->execute([':r' => $resp, ':x' => mb_substr($texto, 0, 500), ':id' => $citaConst['id']]);
            file_put_contents(__DIR__ . '/ia_debug.log', date('c')
                . " | [constancia_respuesta] cita={$citaConst['id']} tel=$telefono resp=$resp | texto=\"" . mb_strimwidth($texto, 0, 120, '…') . "\"\n", FILE_APPEND);
            if ($resp === 'si') {
                $msg = '¡Gracias por confirmarlo! 🙏 Aquí estamos para lo que necesites.';
            } else {
                $msg = $resp === 'no'
                    ? 'Gracias por avisarnos. El Lic. Rubén Buerhend lo revisa y se comunica contigo por este mismo medio. 🙏'
                    : 'Recibimos tu mensaje. El Lic. Rubén Buerhend lo revisa y te contesta por este mismo medio. 🙏';
            }
            whatsapp_enviar($telefono, $msg);
            $pdo->prepare("INSERT INTO whatsapp_conversaciones (telefono, direccion, texto, respondido_por) VALUES (:t, 'saliente', :texto, 'ia')")
                ->execute([':t' => $telefono, ':texto' => $msg]);
            if ($resp !== 'si') {
                $motivo = $resp === 'no'
                    ? 'URGENTE: dijo que NO recibió su asesoría (cita ' . $citaConst['id'] . '). Bot pausado: llámale y resuélvelo antes de que reclame a su banco.'
                    : 'Escribió después del aviso de "no contestó" (cita ' . $citaConst['id'] . '). Bot pausado: contéstale tú.';
                $resumen = $motivo . ' Mensaje: "' . mb_strimwidth($texto, 0, 150, '…') . '"';
                guardar_prospecto($pdo, $telefono, $nombrePerfil, ['tipo' => 'reclamo', 'estado' => '', 'nombre' => '', 'resumen' => $resumen], true, true);
                push_notificar_prospecto($pdo, null,
                    $resp === 'no' ? '🚨 Dice que NO recibió su asesoría' : 'Respondió al aviso de "no contestó"',
                    $telefono . ' — "' . mb_strimwidth($texto, 0, 120, '…') . '"', '/sistema/?abrir=' . urlencode($telefono));
            }
            return;
        }
    }

    // (29-nov-2026, decisión del Lic. Rubén, revisión 1844) Cédula
    // profesional, domicilio del despacho u otros datos del despacho: por
    // seguridad no se dan por aquí. Mensaje fijo, se pausa el bot y se avisa.
    if (whatsapp_texto_pide_datos_despacho($texto)) {
        $mensajeDatos = 'Por seguridad, esos datos los revisas directamente con el Lic. Rubén Buerhend. Ya le avisé para que te conteste personalmente por este mismo WhatsApp. 🙏';
        whatsapp_enviar($telefono, $mensajeDatos);
        $stmt = $pdo->prepare(
            "INSERT INTO whatsapp_conversaciones (telefono, direccion, texto, respondido_por) VALUES (:t, 'saliente', :texto, 'ia')"
        );
        $stmt->execute([':t' => $telefono, ':texto' => $mensajeDatos]);
        file_put_contents(__DIR__ . '/ia_debug.log', date('c')
            . " | [datos_despacho_pausado] tel=$telefono | texto=\"" . mb_strimwidth($texto, 0, 120, '…') . "\"\n", FILE_APPEND);
        ia_registrar_prospecto_atorado(
            $pdo, $telefono,
            ['tipo' => 'asesoria_paga', 'estado' => '', 'nombre' => '', 'resumen' => ''],
            'Pidió datos del despacho (cédula/domicilio). Bot pausado: contestarle personalmente. Mensaje: "' . mb_strimwidth($texto, 0, 150, '…') . '"',
            $nombrePerfil
        );
        return;
    }

    // Respaldo determinístico y GENERAL para reclamos -- no depende de que
    // la IA decida llamar escalar_a_humano (se detectó en producción,
    // repetidas veces, que el modelo solo REDACTA "ya avisé a un abogado"
    // sin de verdad llamar la herramienta, dejando al cliente esperando
    // una escalación que nunca pasó). Esto corta ANTES de llamar a la IA
    // en cuanto el mensaje se parece a un reclamo real -- acusación de
    // fraude/estafa, amenaza de exhibir al despacho, exigir devolución, o
    // insistir en que ya pagó -- sin condición extra (no hace falta que
    // haya una cita de por medio: un reclamo es un reclamo aunque no sea
    // sobre un pago). Contesta con un mensaje fijo, pausa el bot y avisa
    // a un humano, siempre.
    //
    // whatsapp_texto_parece_reclamo() es un regex por palabra clave, sin
    // contexto -- deliberadamente amplio para no dejar pasar un reclamo
    // real, pero por eso mismo puede marcar candidatos que no lo son (bug
    // real detectado: "que TENGAN buen día" se confundía con "engaño").
    // Antes de escalar de verdad, se le pide a una IA chica y rápida
    // (Haiku, ver ia_parece_reclamo_con_contexto en ia_helpers.php) que
    // confirme con el hilo reciente de la conversación -- esa llamada
    // extra solo se gasta en estos candidatos, no en cada mensaje que
    // llega, y por seguridad escala de todos modos si esa confirmación
    // falla por cualquier motivo.
    $pareceReclamo = whatsapp_texto_parece_reclamo($texto);
    if ($pareceReclamo) {
        $stmtHistReclamo = $pdo->prepare('SELECT direccion, texto FROM whatsapp_conversaciones WHERE telefono = :t ORDER BY id DESC LIMIT 10');
        $stmtHistReclamo->execute([':t' => $telefono]);
        $historialReclamo = array_reverse($stmtHistReclamo->fetchAll());
        // El mensaje actual ya quedó como la última fila del historial --
        // se excluye de ahí para no repetirlo también como "último mensaje".
        array_pop($historialReclamo);
        $pareceReclamo = ia_parece_reclamo_con_contexto($texto, $historialReclamo);
    }
    if ($pareceReclamo) {
        file_put_contents(__DIR__ . '/whatsapp_send_debug.log', date('c')
            . " | [respaldo_reclamo] escalando de $telefono | texto=\"" . mb_strimwidth($texto, 0, 80, '…') . "\"\n", FILE_APPEND);
        $mensajeEscalado = 'Entiendo tu molestia -- voy a avisarle de inmediato a un abogado del despacho para que revise tu caso directamente contigo. En breve te contacta por este mismo WhatsApp. 🙏';
        whatsapp_enviar($telefono, $mensajeEscalado);
        $stmt = $pdo->prepare(
            "INSERT INTO whatsapp_conversaciones (telefono, direccion, texto, respondido_por) VALUES (:t, 'saliente', :texto, 'ia')"
        );
        $stmt->execute([':t' => $telefono, ':texto' => $mensajeEscalado]);
        ia_registrar_prospecto_atorado(
            $pdo, $telefono,
            ['tipo' => 'reclamo', 'estado' => '', 'nombre' => '', 'resumen' => ''],
            'Reclamo detectado automáticamente -- revisar la conversación completa. Último mensaje: ' . mb_strimwidth($texto, 0, 200, '…'),
            $nombrePerfil
        );
        return;
    }

    // Soporte técnico del sistema Control de Expedientes -- MISMO número
    // de WhatsApp que el bot de asesoría laboral (se decidió no abrir uno
    // aparte), pero completamente separado en prompt/herramientas/modelo
    // (ver soporte_tecnico_helpers.php) para no mezclar los dos dominios.
    // Detección determinística por el mismo motivo que el reclamo de
    // arriba: nunca se le pregunta a la IA si esto es soporte técnico.
    if (soporte_debe_atender($pdo, $telefono, $texto)) {
        $stmt = $pdo->prepare('SELECT direccion, texto FROM whatsapp_conversaciones WHERE telefono = :t ORDER BY id DESC LIMIT 20');
        $stmt->execute([':t' => $telefono]);
        $historialSoporte = array_reverse($stmt->fetchAll());
        $mensajesSoporte = ia_mensajes_desde_historial($historialSoporte);
        if (!$mensajesSoporte || end($mensajesSoporte)['role'] !== 'user') {
            $mensajesSoporte[] = ['role' => 'user', 'content' => $texto];
        }
        $respuestaSoporte = soporte_responder($pdo, $telefono, $mensajesSoporte, $nombrePerfil);
        whatsapp_enviar($telefono, $respuestaSoporte);
        $stmt = $pdo->prepare(
            "INSERT INTO whatsapp_conversaciones (telefono, direccion, texto, respondido_por) VALUES (:t, 'saliente', :texto, 'ia')"
        );
        $stmt->execute([':t' => $telefono, ':texto' => $respuestaSoporte]);
        return;
    }

    // Patrón real detectado revisando conversaciones completas: cuando el
    // bot ya se había despedido y la persona solo contesta con un
    // agradecimiento/cierre corto ("gracias", "ok", un emoji), el bot le
    // seguía mandando OTRA despedida completa -- se veían cadenas de hasta
    // 15 mensajes seguidos de "gracias"/"con gusto", algo que ningún
    // humano hace. Si el mensaje nuevo es un cierre simple y el ÚLTIMO
    // mensaje saliente ya sonaba a despedida, no se contesta nada más (se
    // corta aquí, antes de gastar IA).
    if (whatsapp_texto_es_cierre_simple($texto)) {
        $stmtUltimoSaliente = $pdo->prepare(
            "SELECT texto FROM whatsapp_conversaciones WHERE telefono = :t AND direccion = 'saliente' ORDER BY id DESC LIMIT 1"
        );
        $stmtUltimoSaliente->execute([':t' => $telefono]);
        $ultimoSaliente = (string)($stmtUltimoSaliente->fetchColumn() ?: '');
        if (whatsapp_texto_parece_despedida($ultimoSaliente)) {
            return;
        }
    }

    ia_generar_y_responder($pdo, $telefono, $messageId, $idPropio);
}

// Genera la respuesta de la IA para lo último que llegó de este número
// (mensaje de texto O archivo) y la manda -- extraído de
// procesar_mensaje_entrante() para que procesar_media_entrante() use
// exactamente el mismo mecanismo (espera para agrupar, doble revisión
// anti-duplicado, retraso natural) en vez de un envío inmediato aparte.
// $idPropio es el id de la fila (texto o archivo) que disparó esta
// llamada -- puede ser null solo si el INSERT correspondiente no llegó a
// correr, en cuyo caso se sigue de todos modos en vez de arriesgarse a
// nunca contestar.
function ia_generar_y_responder(PDO $pdo, string $telefono, string $messageId, ?int $idPropio): void
{
    // Espera para agrupar: si la persona sigue escribiendo (varias burbujas
    // seguidas, o mandando varios archivos), se le da tiempo antes de
    // gastar una llamada de IA. Al terminar la espera se checa si llegó
    // algo MÁS NUEVO de este mismo número mientras tanto -- si sí, esta
    // invocación se retira sin contestar (ni gastar IA): la más reciente
    // hará este mismo checeo y será la que junte todo el bloque y conteste
    // una sola vez.
    if ($idPropio !== null) {
        sleep(WHATSAPP_ESPERA_AGRUPAR_SEGUNDOS);
        $stmt = $pdo->prepare(
            "SELECT id FROM whatsapp_conversaciones WHERE telefono = :t AND direccion = 'entrante' ORDER BY id DESC LIMIT 1"
        );
        $stmt->execute([':t' => $telefono]);
        $masReciente = $stmt->fetch();
        if ($masReciente && (int)$masReciente['id'] !== $idPropio) {
            return;
        }
    }

    // Indicador nativo de WhatsApp "escribiendo..." mientras se genera la
    // respuesta — y punto de partida para medir cuánto tardó todo el
    // proceso, para el retraso natural de abajo.
    // (9-dic-2026) whatsapp_escribiendo_iniciar() además deja el indicador "prendido": se renueva
    // solo cada 20 s MIENTRAS la IA piensa (ia_llamar_claude), no solo en la espera de abajo --
    // antes se apagaba a los 25 s y la persona creía que nadie le contestaba.
    if ($messageId !== '') {
        if (function_exists('whatsapp_escribiendo_iniciar')) {
            whatsapp_escribiendo_iniciar($messageId);
        } else {
            whatsapp_marcar_leido_y_escribiendo($messageId);
        }
    }
    $tiempoInicio = microtime(true);

    $historial = whatsapp_historial_para_ia($pdo, $telefono, 'direccion, texto, media_ruta, media_mime');

    $mensajesIA = ia_mensajes_desde_historial($historial, whatsapp_rutas_archivos_sobre_tope($pdo, $telefono));
    if (!$mensajesIA || end($mensajesIA)['role'] !== 'user') {
        // No debería pasar -- el mensaje/archivo que disparó esta llamada
        // ya quedó insertado en whatsapp_conversaciones antes de llegar
        // aquí, así que el historial siempre debería terminar en 'user'.
        return;
    }

    $resultado = ia_responder_whatsapp($pdo, $mensajesIA, $telefono);
    $respuesta = $resultado['texto'];
    if ($respuesta === IA_FALLBACK_TEXTO) {
        // (9-dic-2026) La IA no pudo contestar: el cliente recibe "en un momento te contesto" y
        // cron_reanudar_horario.php lo reintenta solo; al Lic. le llega la alarma.
        if (function_exists('bot_alarma')) bot_alarma('ia', '🚨 El bot no pudo pensar la respuesta',
            "La IA no contestó a $telefono (Anthropic caído o sin saldo). Se reintenta solo cada 15 min.");
    }

    // Ya no hay contacto gratis para nadie (el despacho lo eliminó por
    // completo) -- todo interesado se empuja a la asesoría de pago. Un
    // lead de asesoría paga NO se guarda aquí todavía: el bot ya trae los
    // horarios/link de pago dentro de $respuesta (ver
    // ofrecer_horarios_asesoria/confirmar_horario_asesoria en
    // ia_helpers.php) y sigue el flujo solo -- para no llenarle Prospectos
    // al despacho con interesados que todavía no pagan, esos leads solo se
    // guardan si el flujo automático se atora o si el pago se confirma
    // (ver ia_registrar_prospecto_atorado en ia_helpers.php y
    // mercadopago_webhook.php).

    // Retraso natural antes de contestar, proporcional a lo largo de la
    // respuesta (con variación al azar), restando lo que ya tardó la
    // llamada a la IA. El tope solía ser de 28s duros porque Meta esperaba
    // la confirmación del webhook en poco tiempo -- pero eso ya no aplica:
    // whatsapp_webhook.php/whatsapp_relay.php le confirman a Meta DE
    // INMEDIATO, antes de llamar a procesar_mensaje_entrante(), así que
    // todo esto ya corre en segundo plano y no hay riesgo de que Meta
    // reintente por tardanza. Patrón real reportado por varios clientes:
    // con el tope viejo, una respuesta larga (varios párrafos con
    // desglose legal) se mandaba en el mismo tiempo que una corta de una
    // línea -- imposible que alguien haya tecleado tanto texto tan
    // rápido, delatando que contesta un sistema. Ahora el tope es 75s
    // (bastante por debajo del set_time_limit del webhook, para no
    // arriesgar que el script se corte antes de mandar la respuesta).
    // Cuando la respuesta usó calcular_estimado_liquidacion (uso_calculo),
    // el tope normal de 75s sigue delatando que es un sistema: un abogado
    // de verdad haciendo a mano un desglose de aguinaldo, vacaciones,
    // prima de antigüedad e indemnización con centavos exactos tarda
    // bastante más que eso. Reportado por un cliente real: "se nota que
    // es la IA porque hace muy rápido los cálculos". Ya no se detecta por
    // pdf_calculo (el PDF ya no se manda automático gratis, ver REGLA
    // DURA del documento membretado) -- ahora cada respuesta se
    // manda en una sola burbuja (sin pausas entre burbujas), así que el
    // margen hasta el límite de 200s del script es más holgado que antes,
    // pero se deja el mismo tope de 110s por seguridad.
    $esCalculo = $resultado['uso_calculo'] ?? false;
    $segundosBase = max(20, mb_strlen($respuesta) / 9) + random_int(-1, 3);
    $segundosDeseados = $esCalculo
        ? min(110, max(50, $segundosBase + random_int(30, 70)))
        : min(75, max(20, $segundosBase));
    $segundosFaltantes = $segundosDeseados - (microtime(true) - $tiempoInicio);
    if ($segundosFaltantes > 0) {
        // El indicador nativo de "escribiendo..." dura máximo ~25s y hay
        // que renovarlo mientras dure la espera -- con el tope viejo de
        // 28s alcanzaba con renovarlo una sola vez a la mitad, pero con
        // esperas más largas hace falta renovarlo varias veces seguidas
        // (cada 20s) para que no desaparezca antes de que llegue la
        // respuesta.
        $segundosRestantes = $segundosFaltantes;
        while ($segundosRestantes > 20 && $messageId !== '') {
            usleep(20 * 1_000_000);
            $segundosRestantes -= 20;
            if (function_exists('whatsapp_escribiendo_mantener')) {
                whatsapp_escribiendo_mantener();
            } else {
                whatsapp_marcar_leido_y_escribiendo($messageId);
            }
        }
        if ($segundosRestantes > 0) {
            usleep((int)($segundosRestantes * 1_000_000));
        }
    }

    // Segunda revisión, justo antes de mandar -- la primera (arriba, antes
    // de llamar a la IA) solo cubre los primeros WHATSAPP_ESPERA_AGRUPAR_SEGUNDOS
    // segundos, pero el proceso completo (llamada a la IA + el retraso
    // natural de 20-28s de más abajo) tarda 35-45 segundos en total. Bug
    // real detectado en producción: docenas de clientes recibieron 2
    // respuestas casi idénticas seguidas en un solo día porque mandaban una
    // segunda burbuja DESPUÉS de los primeros segundos pero DENTRO de esos
    // 35-45s totales, y nadie volvía a checar hasta que ya era tarde. Si ya
    // hay algo más nuevo, esta respuesta quedó desactualizada -- se
    // descarta sin mandarla (ni guardarla ni mandar su PDF si traía): el
    // procesamiento del mensaje nuevo, que sí va a incluir este último
    // mensaje en su historial completo, es el que contesta.
    if ($idPropio !== null) {
        $stmtRecheck = $pdo->prepare(
            "SELECT id FROM whatsapp_conversaciones WHERE telefono = :t AND direccion = 'entrante' ORDER BY id DESC LIMIT 1"
        );
        $stmtRecheck->execute([':t' => $telefono]);
        $masRecienteAhora = $stmtRecheck->fetch();
        if ($masRecienteAhora && (int)$masRecienteAhora['id'] !== $idPropio) {
            if (function_exists('whatsapp_escribiendo_terminar')) whatsapp_escribiendo_terminar();
            return;
        }
    }

    if (function_exists('whatsapp_escribiendo_terminar')) whatsapp_escribiendo_terminar();
    if (!whatsapp_enviar_respuesta($pdo, $telefono, $respuesta)) {
        if (function_exists('bot_alarma')) bot_alarma('envio', '🚨 WhatsApp no dejó mandar una respuesta',
            "No salió la respuesta a $telefono. Revisa debug_ver_log_whatsapp.php.");
    }
}

// Contesta automáticamente, en cuanto abre el horario de atención, la
// pregunta de un cliente que se quedó sin respuesta real porque escribió
// fuera de horario (solo recibió el aviso automático) — para que no se
// quede colgado esperando hasta que él mismo vuelva a escribir. Pensada
// para correr desde un Cron Job — ver cron_reanudar_horario.php.
// Devuelve ['ok' => bool, 'motivo' => string].
function reanudar_conversacion_fuera_horario(PDO $pdo, string $telefono): array
{
    $stmt = $pdo->prepare('SELECT pausado_bot, tipo FROM prospectos WHERE telefono = :t LIMIT 1');
    $stmt->execute([':t' => $telefono]);
    $prospecto = $stmt->fetch();
    if ($prospecto && (int)$prospecto['pausado_bot'] === 1) {
        // pausado_bot=1 no significa que alguien esté contestando en este
        // momento — significa que ya es un prospecto real (normalmente un
        // lead de despido) y el bot se hizo a un lado a propósito para que
        // un abogado le dé seguimiento personal. Puede llevar ahí un rato
        // sin que nadie lo haya visto todavía — revisar Prospectos (WhatsApp).
        return ['ok' => false, 'motivo' => 'Ya es un prospecto registrado (bot pausado a propósito) — pendiente de seguimiento personal en Prospectos (WhatsApp), no de una respuesta automática.'];
    }
    // (9-dic-2026) Número bloqueado (numeros_bloquear.php): el flujo normal nunca le contesta;
    // este reintento tampoco (antes sí podía hacerlo).
    $stmtBloq = $pdo->prepare('SELECT 1 FROM numeros_bloqueados WHERE telefono = :t');
    $stmtBloq->execute([':t' => $telefono]);
    if ($stmtBloq->fetchColumn()) {
        return ['ok' => false, 'motivo' => 'Número bloqueado: no se le contesta automático.'];
    }

    $historial = whatsapp_historial_para_ia($pdo, $telefono, 'direccion, texto, creado_en, media_ruta, media_mime');
    if (!$historial) {
        return ['ok' => false, 'motivo' => 'No hay mensajes para este número.'];
    }

    // Quita el/los avisos automáticos de "fuera de horario" del final —
    // no son parte real de la conversación, nada más se mandaron mientras
    // estaba cerrado.
    // (9-dic-2026) También el "Gracias por tu mensaje, en un momento te contesto." (IA_FALLBACK_TEXTO):
    // sale cuando el bot falló, y aquí se le vuelve a contestar de verdad.
    while ($historial && end($historial)['direccion'] === 'saliente' && (in_array(end($historial)['texto'], [WHATSAPP_MENSAJE_FUERA_HORARIO, WHATSAPP_MENSAJE_FUERA_HORARIO_VIEJO], true) || strpos((string)end($historial)['texto'], IA_FALLBACK_TEXTO) === 0)) {
        array_pop($historial);
    }
    if (!$historial) {
        return ['ok' => false, 'motivo' => 'No queda nada pendiente que contestar.'];
    }

    // WhatsApp/Meta rechaza mandar un mensaje libre si ya pasaron más de 24h
    // desde el último mensaje del cliente -- sin este freno, un número que
    // quedó así (por lo que sea nunca se le contestó a tiempo) se queda
    // "atorado" para siempre: cada corrida de este cron (cada 15-30 min, sin
    // parar) volvía a llamar a la IA completa (prompt grande, hasta 4
    // rondas) para terminar fallando el envío de todas formas, sin nunca
    // resolverse -- un gasto real que solo crecía con cada número nuevo que
    // caía en esta trampa. Se corta ANTES de gastar nada en la IA.
    $ultimoEntrante = null;
    for ($i = count($historial) - 1; $i >= 0; $i--) {
        if ($historial[$i]['direccion'] === 'entrante') {
            $ultimoEntrante = $historial[$i]['creado_en'];
            break;
        }
    }
    if ($ultimoEntrante !== null && (time() - strtotime($ultimoEntrante)) > 23 * 3600) {
        return ['ok' => false, 'motivo' => 'Ya pasaron más de 23h desde el último mensaje del cliente -- WhatsApp ya no deja mandar un mensaje libre. No se llamó a la IA.'];
    }

    // Mensaje reciente: lo está contestando ahorita el flujo normal del
    // webhook (espera para agrupar de 30s + IA + retraso natural de hasta
    // ~2 min). Bug real (13-14 nov 2026, 50 casos en 7 días): este cron
    // corre cada 15 min y, en horario de atención, agarraba también esas
    // conversaciones en pleno proceso -- el cliente recibía 2 respuestas
    // casi idénticas con 5-90 segundos de diferencia, siempre a los
    // :00/:15/:30/:45. La antigüedad se mide en la base (NOW() de MySQL),
    // no con time() de PHP, para no depender de que ambos relojes tengan
    // la misma zona horaria.
    $stmtEdad = $pdo->prepare(
        "SELECT TIMESTAMPDIFF(SECOND, MAX(creado_en), NOW()) FROM whatsapp_conversaciones
         WHERE telefono = :t AND direccion = 'entrante'"
    );
    $stmtEdad->execute([':t' => $telefono]);
    $segundosDesdeUltimo = $stmtEdad->fetchColumn();
    if ($segundosDesdeUltimo !== null && $segundosDesdeUltimo !== false && (int)$segundosDesdeUltimo < 600) {
        return ['ok' => false, 'motivo' => 'El cliente escribió hace menos de 10 minutos -- lo está contestando el flujo normal del bot, no este cron.'];
    }

    $mensajesIA = ia_mensajes_desde_historial($historial, whatsapp_rutas_archivos_sobre_tope($pdo, $telefono));
    if (!$mensajesIA || end($mensajesIA)['role'] !== 'user') {
        return ['ok' => false, 'motivo' => 'No se encontró un mensaje del cliente pendiente de contestar.'];
    }

    $resultado = ia_responder_whatsapp($pdo, $mensajesIA, $telefono);
    $respuesta = $resultado['texto'];

    if ($respuesta === IA_FALLBACK_TEXTO) {
        return ['ok' => false, 'motivo' => 'La IA no pudo contestar (revisa credenciales/saldo de Anthropic).'];
    }

    if (!whatsapp_enviar_respuesta($pdo, $telefono, $respuesta)) {
        return ['ok' => false, 'motivo' => 'No se pudo enviar el mensaje por WhatsApp (revisa whatsapp_send_debug.log — puede ser que ya pasaron más de 24h desde su último mensaje).'];
    }

    return ['ok' => true, 'motivo' => ''];
}

// Reintenta contestar una conversación cuyo último mensaje fue la
// respuesta de emergencia (IA_FALLBACK_TEXTO) — típicamente porque en ese
// momento la API de Claude falló (sin saldo, credencial inválida, etc.).
// Se usa desde "Conversaciones (WhatsApp)" para recuperar esos casos una
// vez arreglado el problema, sin esperar a que el cliente vuelva a escribir.
// Devuelve ['ok' => bool, 'motivo' => string] — motivo solo se llena si ok=false.
function reintentar_conversacion_fallida(PDO $pdo, string $telefono): array
{
    // Si un humano ya tomó el caso, no lo interrumpimos con una respuesta
    // automática — mismo criterio que procesar_mensaje_entrante().
    $stmt = $pdo->prepare('SELECT pausado_bot, tipo FROM prospectos WHERE telefono = :t LIMIT 1');
    $stmt->execute([':t' => $telefono]);
    $prospecto = $stmt->fetch();
    if ($prospecto && (int)$prospecto['pausado_bot'] === 1) {
        return ['ok' => false, 'motivo' => 'Un humano ya está atendiendo esta conversación.'];
    }

    $historial = whatsapp_historial_para_ia($pdo, $telefono, 'direccion, texto, media_ruta, media_mime');
    if (!$historial) {
        return ['ok' => false, 'motivo' => 'No hay mensajes para este número.'];
    }

    // Antes de corregir el flujo de varias rondas, el texto de emergencia a
    // veces salía pegado con un texto genérico adicional (p. ej. leads de
    // asesoría vieja) — por eso se compara con "empieza con" y no con
    // igualdad exacta, para poder recuperar también esos casos viejos.
    $ultimo = end($historial);
    if ($ultimo['direccion'] !== 'saliente' || strpos($ultimo['texto'], IA_FALLBACK_TEXTO) !== 0) {
        return ['ok' => false, 'motivo' => 'Esta conversación ya tiene una respuesta real; no hace falta reintentar.'];
    }

    // El historial que se manda a Claude debe terminar en un mensaje del
    // cliente (role=user) — se descarta la respuesta de emergencia previa.
    array_pop($historial);
    $mensajesIA = ia_mensajes_desde_historial($historial, whatsapp_rutas_archivos_sobre_tope($pdo, $telefono));
    if (!$mensajesIA || end($mensajesIA)['role'] !== 'user') {
        return ['ok' => false, 'motivo' => 'No se encontró un mensaje del cliente pendiente de contestar.'];
    }

    $resultado = ia_responder_whatsapp($pdo, $mensajesIA, $telefono);
    $respuesta = $resultado['texto'];

    if ($respuesta === IA_FALLBACK_TEXTO) {
        return ['ok' => false, 'motivo' => 'La IA sigue sin poder contestar (revisa las credenciales o el saldo de Anthropic).'];
    }

    if (!whatsapp_enviar_respuesta($pdo, $telefono, $respuesta)) {
        return ['ok' => false, 'motivo' => 'No se pudo enviar el mensaje por WhatsApp.'];
    }

    return ['ok' => true, 'motivo' => ''];
}
