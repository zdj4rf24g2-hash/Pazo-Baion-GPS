# PAZO BAION GPS · BETA v9.9.0

Base: v9.8.9 (30/11/2026). Esta versión es una beta de pruebas, no una versión validada para producción.

## Instalación segura
1. Desde la aplicación anterior, exportar una copia JSON completa y conservarla fuera del navegador. Guardar también los GeoJSON originales. No borrar datos de Safari.
2. Conservar el ZIP anterior. Publicar los archivos de esta versión sin subcarpetas y con HTTPS. No sustituir inicialmente la aplicación de trabajo si puede usarse una URL de pruebas independiente; en esa URL importar solo una copia de pruebas.
3. Abrir la app con internet. Para la prueba offline, esperar a que en Gestión de datos aparezca que la aplicación está preparada, cerrar todas las ventanas de la versión anterior y reabrir. La primera descarga de Leaflet requiere conectividad. El mapa satélite sigue siendo online; no se descarga masivamente.
4. Probar con parcelas y trabajos ficticios. Seguir las pruebas de la auditoría una a una. No utilizar esta beta como único registro del trabajo real hasta aprobarlas.
5. Si se detecta un fallo, registrar pantalla, pasos, versión y datos ficticios. Para volver atrás, conservar/exportar los datos primero: el diario activo de v9.9.0 no es directamente legible por v9.8.9. No eliminar datos locales para solucionar problemas.

## Archivos
`app.js`: lógica de aplicación; `reliability-v99.js`: funciones de identificación, tramos y diario de trabajos activos; `campaign-v97.js`: archivo histórico y numeración; `sw.js`: caché de aplicación; `pdf-v95.js`: informes PDF; `data.js`: listas de ejemplo; `index.html`, `styles.css`, imágenes y manifiesto: interfaz.

## Auditoría
`AUDITORIA_v9_9_0.md`: alcance y pruebas. `PRUEBAS_LOGICA_v9_9_0.cjs`: comprobaciones reproducibles con Node.js, desde la carpeta descomprimida, `node PRUEBAS_LOGICA_v9_9_0.cjs`. No utiliza datos reales ni ejecuta la interfaz.
