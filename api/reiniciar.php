<?php
// (5-dic-2026, OK del Lic.) "Reiniciar" el sistema en un aparato: borra lo que el
// navegador guardó (service worker, caché, almacenamiento local) y manda a la
// pantalla de entrada. Vive en /api/ porque el service worker nunca intercepta
// /api/: así esta página llega fresca del servidor aunque lo guardado esté trabado.
// No toca nada del servidor ni de la base de datos.
header('Content-Type: text/html; charset=utf-8');
header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
header('Pragma: no-cache');
// Los navegadores que lo entienden borran solos caché y almacenamiento (no las cookies).
header('Clear-Site-Data: "cache", "storage"');
?><!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Reiniciar sistema</title>
<style>
body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:#f4f3ee;color:#16233d;}
.caja{max-width:420px;margin:60px auto;padding:28px 22px;background:#fff;border-radius:12px;box-shadow:0 2px 12px rgba(0,0,0,.08);text-align:center;}
h1{font-size:20px;margin:0 0 12px;}
p{font-size:15px;line-height:1.45;margin:8px 0;}
a.boton{display:inline-block;margin-top:16px;padding:12px 22px;border-radius:8px;background:#16233d;color:#fff;text-decoration:none;font-size:15px;}
</style>
</head>
<body>
<div class="caja">
  <h1 id="titulo">Limpiando el sistema en este aparato…</h1>
  <p id="texto">Espera unos segundos.</p>
  <a class="boton" id="boton" href="/sistema/?reiniciado=1" style="display:none">Entrar al sistema</a>
</div>
<script>
(function(){
  var pasos = [];
  function listo(){
    document.getElementById('titulo').textContent = 'Listo, ya se limpió';
    document.getElementById('texto').innerHTML = 'Ahora entra con tu correo y contraseña.<br><small style="color:#667">Si usas notificaciones, vuelve a tocar "Activar notificaciones" en el menú.</small>';
    document.getElementById('boton').style.display = 'inline-block';
    setTimeout(function(){ location.replace('/sistema/?reiniciado=' + Date.now()); }, 2500);
  }
  try{ localStorage.clear(); }catch(e){}
  try{ sessionStorage.clear(); }catch(e){}
  if('serviceWorker' in navigator && navigator.serviceWorker.getRegistrations){
    pasos.push(navigator.serviceWorker.getRegistrations().then(function(rs){
      return Promise.all(rs.map(function(r){ return r.unregister(); }));
    }).catch(function(){}));
  }
  if(window.caches && caches.keys){
    pasos.push(caches.keys().then(function(ks){
      return Promise.all(ks.map(function(k){ return caches.delete(k); }));
    }).catch(function(){}));
  }
  // Aunque algo tarde o falle, a los 4 segundos sigue.
  var hecho = false;
  function fin(){ if(!hecho){ hecho = true; listo(); } }
  Promise.all(pasos).then(fin, fin);
  setTimeout(fin, 4000);
})();
</script>
</body>
</html>
