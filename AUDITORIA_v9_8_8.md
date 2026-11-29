# Auditoría técnica · Beta v9.8.8

Fecha: 24/11/2026. Base: v9.8.7.

## Alcance y causa

Corrección limitada a la validación de anillos de parcelas. Los vértices consecutivos que comparten longitud y latitud se omiten en una matriz temporal antes de verificar el contorno. El objeto GeoJSON original permanece intacto. No se cambia el diseño, el selector de archivos, el historial, los informes ni la lógica de trabajos. Se actualizan las referencias de versión y la documentación.

## Verificación realizada

- 29 comprobaciones automáticas superadas con las funciones extraídas del código entregado.
- Reproducido el rechazo en v9.8.7 del archivo aportado; comprobada su aceptación en v9.8.8 y la de sus seis parcelas.
- El objeto de prueba se congeló recursivamente: la validación no modifica las coordenadas ni las propiedades originales.
- Casos sintéticos: duplicados intermedios, iniciales y de cierre; anillos degenerados; cierre ausente; cruces; retroceso; contacto entre vértices no adyacentes; coordenadas inválidas; polígonos y multipolígonos; capas vacías.
- Conservados los controles de geometría defectuosa. La capa vacía de incidencias sigue siendo válida.
- Comparación de app.js: únicamente cambian la validación indicada y el texto de versión. Todas las claves de almacenamiento son idénticas a v9.8.7.
- Sintaxis JavaScript, manifiesto JSON y referencias locales de index.html verificados.
- Entrega con archivos directamente en la raíz, sin capas ni registros reales.

## Límites y pendiente

No se ha ejecutado una prueba interactiva de esta versión en Safari de iPhone. Es necesario confirmar en el terminal la importación, visualización y recuperación al reabrir. Las pruebas no acreditan el estado de los datos almacenados en el iPhone.

El acceso directo a una carpeta concreta del selector de Archivos no se implementa: requiere acordar una alternativa compatible con Safari. Los conjuntos guardados siguen disponibles mediante el mecanismo existente.
