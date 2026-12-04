# PAZO BAION GPS — Beta v9.9.1 provisional
Base: v9.9.0. Entrega parcial de pruebas, NO sustituye a la versión vigente.

1. Exporta una copia JSON completa desde la versión vigente y consérvala fuera de Safari; guarda los GeoJSON originales. No borres datos de Safari.
2. Conserva el ZIP v9.9.0. Para probar sin tocar datos existentes, usa otro origen web (otro dominio o subdominio), o un dispositivo/perfil de navegador aislado, con HTTPS. Otra ruta/repositorio dentro del mismo dominio github.io no garantiza aislamiento del almacenamiento. No publiques estos archivos en la aplicación vigente.
3. Descomprime sin subcarpetas y publica solo los archivos de aplicación; los Markdown y CJS son documentación y pruebas locales. Importa únicamente datos ficticios en el entorno de pruebas.
4. Comprueba la aplicación inicialmente con red. Para abrir offline, el service worker debe completar su instalación; la primera carga de Leaflet requiere conectividad. No se descargan imágenes para usar sin conexión; el PDF usa croquis cuando no obtiene la ortofoto.
5. Lee INSTRUCCIONES_v9_9_1_PROVISIONAL.md y AUDITORIA_v9_9_1_PROVISIONAL.md. No uses la beta como único registro de trabajos reales.

## Pruebas automáticas locales
Desde la carpeta descomprimida, ejecutar con Node.js:
- node PRUEBAS_LOGICA_v9_9_0.cjs
- node PRUEBAS_PROVISIONALES_v9_9_1.cjs

No requieren parcelas reales ni acceso a servicios externos.
