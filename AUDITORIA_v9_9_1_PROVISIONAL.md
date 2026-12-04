# Auditoría de entrega — v9.9.1 provisional
Fecha 04/12/2026. Base intacta: v9.9.0.

## Cambios realizados
- app.js: contadores, reloj persistente aun con GPS deficiente, interrupciones diferenciadas, separación de rutas ante pérdidas de calidad GPS, consultas de viento limitadas por intervalo y referidas a la parcela, avisos, ficha y preparación de mapas PDF/diario de poda.
- index.html/styles.css: contadores, desplazamiento de toda la ficha, mapa de informe ampliado, leyendas y filtros diarios, textos de indicadores.
- report-map-v991.js: ortofoto documental PNOA por WMS 1.3.0, EPSG:3857, proyección uniforme, geometrías superpuestas, fuente; salida JPEG o ausencia explícita de imagen, sin persistir ortofotos.
- pdf-v95.js: inclusión JPEG en PDF, mapa vectorial de respaldo ampliado, totales y fuente del viento.
- sw.js: caché de aplicación versionada, módulo nuevo incluido. Sin descarga offline de imágenes. data.js/manifest.json: identificación provisional.
- Se conservan las claves de almacenamiento existentes, las funciones de archivo y las pruebas anteriores. No se ha ejecutado una migración real sobre datos del usuario.

## Verificaciones realizadas
- Sintaxis JavaScript (app, mapa, PDF, service worker): correcta.
- 13 comprobaciones de lógica heredadas (PRUEBAS_LOGICA_v9_9_0.cjs): correctas.
- 10 comprobaciones nuevas (PRUEBAS_PROVISIONALES_v9_9_1.cjs): correctas. Tiempo pendiente y confirmado, tipo de evento, trabajo sin GPS, ausencia de puente entre partes, viento de parcela, ausencia de duplicados, nueva consulta tras 30 min, escala uniforme y CRS.
- Chromium en entorno local: comprobación de CSS con viewport móvil de 375 × 750, toda la ficha desplazable, sin scroll interior, mapa de informe 336 px; indicadores permiten texto multilínea. No equivale a prueba real de Safari/iPhone.
- Chromium con imagen JPEG sintética servida mediante interceptación local de la petición WMS: composición de mapa, inclusión de JPEG y PDF válido de tres páginas. Se verificó el PDF mediante PyMuPDF y su representación gráfica. Prueba de fallo de petición: se obtiene nulo y se genera croquis vectorial, PDF válido de tres páginas. Las imágenes de prueba no son ortofotos reales ni se incluyen en el ZIP.
- Identificadores HTML: sin duplicados. Los identificadores referenciados de forma dinámica o ausentes ya presentes en la base no se modificaron.

## Límites / comprobaciones pendientes
- El entorno de ejecución no resuelve www.ign.es. No se ha verificado la respuesta real del WMS, permisos CORS ni la disponibilidad/resolución de ortofotografía en las parcelas. Fuente pública documentada: https://pnoa.ign.es/pnoa-imagen/visualizadores-y-servicios-web ; servicio https://www.ign.es/wms-inspire/pnoa-ma . Se ha elegido PNOA como ortofoto aérea (no imagen satelital estricta), solo para mapas documentales nuevos. El mapa operativo mantiene su proveedor original. El respaldo se activa si no se puede generar la imagen.
- No se ha ejecutado la aplicación completa en Safari/iPhone ni se ha probado la descarga de PDF tras la espera asíncrona de cartografía en iOS. Tampoco se verificaron GPS físico, viento real, service worker con nueva versión, integración de datos existentes ni el funcionamiento sobre GitHub Pages.
- Los cambios de viento se han comprobado con respuesta simulada, no con una observación meteorológica real. El intervalo periódico depende de que la aplicación siga ejecutándose. No se garantiza el seguimiento en segundo plano de iOS.
- El tiempo transcurrido en informes pendientes se limita a registros disponibles; no incorpora automáticamente el tiempo posterior al último registro. No se ha auditado exhaustivamente la atribución de interrupciones de más de una jornada.
- Pendientes todas las demás mejoras que se enumeran en INSTRUCCIONES_v9_9_1_PROVISIONAL.md. Esta entrega no constituye cierre de auditoría de las 15 pruebas iniciales ni versión definitiva.
