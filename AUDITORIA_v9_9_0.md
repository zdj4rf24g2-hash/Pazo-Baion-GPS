# Auditoría técnica · PAZO BAION GPS BETA v9.9.0
Fecha: 01/12/2026. Base intacta: PAZO_BAION_GPS_BETA_v9_8_9(1).zip.

## Alcance y resultados por corrección

| Nº | Cambio implementado | Verificación y límites |
|---|---|---|
| 01 | Nuevo diario activo IndexedDB separado del archivo histórico. Metadatos y puntos originales/depurados en una transacción; escritura de puntos nuevos por índice; cola de escrituras, migración de fichas locales, advertencia persistente y exportación de emergencia. | Revisión estática. Se sigue copiando la ficha en memoria y se conserva la vía de respaldo local. No se ha podido probar IndexedDB real, cierre forzado, reinicio, cuota ni recuperación. No garantiza persistencia ante borrado del navegador. |
| 02 | Screen Wake Lock cuando disponible; liberación al parar; interrupciones detectadas por ocultación, pérdida de señal o reloj; registro y confirmación de tiempo total/parcial/nulo sin fabricar GPS. | Simulación de cómputo total superada. El GPS en segundo plano no se garantiza. Falta validar avisos, pausa, cancelación, restauración y todos los desgloses por jornada. El umbral técnico de detección es 45 s. |
| 03 | Tramos GPS independientes tras reanudar y huecos de señal; mapas, PDF, SVG, GeoJSON, GPX y KML respetan tramos. | Simulación sin puente ni distancia falsa superada. No se recalculan distancias históricas anteriores a esta versión; los informes/mapas deben probarse en dispositivo. |
| 04 | Service Worker con caché versionada de recursos locales y Leaflet 1.9.4 con SRI. | Implementación parcial pendiente de prueba real: requiere primera carga online y CDN disponible. No se pudo descargar Leaflet desde este entorno ni comprobar instalación/activación; no hay mapas satélite offline. |
| 05 | Filtro de coordenadas, antigüedad (30 s), precisión, velocidad y orden temporal; excluye dudosos; no fuerza validez; completa punto inicial si llega una lectura válida del primer tramo. | Simulaciones de posición de 80 m rechazada, posición dudosa excluida, dato antiguo rechazado y punto inicial recuperado: superadas. Umbrales de precisión/velocidad preexistentes conservados; falta calibración real en viña. |
| 06 | Identificador nativo de GeoJSON prioritario; si falta, identificador interno y alias de geometría antigua. Para sustituir un conjunto se puede confirmar asociación por nombre único. | Simulaciones con cambio de perímetro/ID estable y generación de ID superadas. Si cambian nombre y geometría sin ID original, no se puede deducir automáticamente identidad; mantener un ID en los GeoJSON. No alterar históricos originales. |
| 07 | Viento automático cada 30 min, reintento tras error a los 2 min, hora de última consulta válida, aviso de dato desactualizado y distinción modelizado/medido. | Revisión estática; no se ha probado API real o ausencia de cobertura. Umbrales de viento preexistentes son orientativos, no límites de etiqueta de producto. |
| 08 | Validación adicional de geometrías, anillos interiores, coordenadas y fichas/capas importadas antes de escritura. | Simulaciones de polígono correcto, hueco fuera del perímetro y coordenada inválida superadas. No es validador GeoJSON/JSON Schema completo; queda probar solapamientos MultiPolygon y copias antiguas reales (copias de prueba). |
| 09 | Escape de etiquetas de mapa, restricción de fotografías a data URL raster base64, política CSP de scripts. | Simulación de escape y URL de foto manipulada superada. No es una auditoría de seguridad exhaustiva; falta prueba visual con archivo malicioso ficticio. |
| 10 | Copia incluye operario de terminal, fecha de última exportación iniciada y propuesta individual de sustitución de ficha más reciente. | Revisión estática. No sustituye fichas activas. No se confirma que el usuario haya guardado el archivo en Archivos; comprobar exportar/importar y conflictos en el iPhone. |
| 11 | Incidencias nuevas asociadas al ID de parcela y conjunto; filtros cartográficos por ID. | Revisión estática. Incidencias antiguas sin ID mantienen criterio por nombre (no se adivina pertenencia). Probar dos conjuntos con nombres coincidentes. |
| 12 | Estudio PNOA: IGN/CNIG ofrece ortofoto máxima actualidad WMS/WMTS y COG; Galicia 2023 tiene ortofotos de 15 cm según catálogo oficial. | Se conserva Esri; no se ha comparado visualmente una parcela de trabajo ni incorporado una capa nueva. No se ha autorizado un cambio de proveedor sin comparación. Para el uso offline se requiere estudiar permisos, formato y tamaño de descarga. Fuentes: https://pnoa.ign.es/web/portal/pnoa-imagen/ortofotos-pnoa-maxima-actualidad ; https://datos.gob.es/es/catalogo/e0dat0002-ortofotos-pnoa-anual-de-2023 . |
| 13 | Aviso por posibles tramos duplicados (extremos a 1,5 m, en ambos sentidos), historial de cambios, botón Deshacer cambio. | Revisión estática. Conserva marcado manual a dos toques. No se ha probado el flujo táctil ni el almacenamiento de edición/borrado. |
| 14 | Nuevo módulo de fiabilidad; limita redibujado GPS a una vez por segundo. | Reorganización parcial, no modularización completa; no se dispone de medición de memoria, CPU o rendimiento de mapas. |
| 15 | Se elimina temporizador artificial de cuatro segundos; inicio al terminar la carga. | Revisión estática. Icono propio pendiente de diseño y autorización; no se modifica el arte existente. |

## Pruebas ejecutadas
- `node --check`: todos los JavaScript, incluido Service Worker, sin errores de sintaxis.
- Manifiesto JSON válido. IDs HTML: 221 sin duplicados. Los IDs de botones generados dinámicamente se mantienen.
- 13 comprobaciones de lógica con Node.js/VM y datos ficticios: superadas (ver PRUEBAS_LOGICA_v9_9_0.cjs).
- Se intentó abrir la app mediante Chromium con servidor HTTP local: `ERR_BLOCKED_BY_ADMINISTRATOR`. No se acredita renderización, persistencia IndexedDB, PDF real, mapas, caché offline ni funcionamiento en Safari/iPhone.
- ZIP plano, sin información real y sin subcarpetas. Versión base no modificada.

## Pruebas reales propuestas (orden 01–15)
1. Crear trabajo ficticio, recorrer, pausar, cerrar y reabrir; comprobar historial y recuperación; exportar respaldo y reiniciar.
2. Trabajando, bloquear/reabrir, confirmar tiempo completo, parcial y nulo; observar pantalla encendida y parada voluntaria.
3. Recorrer dos tramos separados por pausa y desplazamiento; revisar distancia, mapa, exportaciones e informe.
4. Primera apertura online, después modo avión: abrir app, capas, GPS, ficha e informe; comprobar avisos y ausencia de imágenes.
5. Probar al aire libre, GPS débil y comienzo sin señal; revisar precisión y puntos descartados.
6. Importar nueva geometría con mismo ID dentro del mismo conjunto; consultar histórico y pendiente.
7. Iniciar tratamiento ficticio; observar fecha de viento, desconectar, esperar reintento y reconectar.
8. Importar GeoJSON/copias ficticios mal formados; verificar rechazo sin perder datos.
9. Importar etiquetas con caracteres HTML y fotografía ficticia manipulada; verificar que no se interpreta código.
10. Exportar JSON, comprobar operario y fecha, importar una copia más reciente con ID coincidente y rechazar/aceptar explícitamente.
11. Crear incidencias en dos conjuntos con parcelas homónimas, comprobar filtros y exportar.
12. Comparar Esri y PNOA en parcela de prueba mediante visores oficiales, antes de integrar un proveedor nuevo.
13. Marcar un tramo de poda, repetir, editar, borrar y deshacer; comprobar jornada e histórico.
14. Trabajo ficticio largo, revisar fluidez, consumo y guardado. No realizar prueba con datos reales como única copia.
15. Cerrar y abrir app, comprobar que no existe espera fija; diseño del icono pendiente.

Estado final: beta entregable para pruebas, NO validada para uso real. Las 15 líneas de trabajo se han abordado, pero 04, 12, 14 y 15 tienen alcance parcial o pendiente y el resto requiere validación operativa. No afirmar que las 15 están totalmente superadas.
