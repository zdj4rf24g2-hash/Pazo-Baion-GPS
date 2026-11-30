# Auditoría técnica · Beta v9.8.9

Fecha: 30/11/2026. Base: v9.8.8.

## Alcance

Cambios solicitados en la pantalla de poda, ampliación del mapa con marcado y edición, reloj en pausa, fondo satélite y animación inicial. Se conserva el resto de funciones y diseño.

## Resultado de comprobaciones

18 pruebas automáticas de lógica superadas, ejecutando el código de app.js en un entorno simulado con controles y almacenamiento sustituidos para las pruebas:

1. Una poda pendiente con fecha de inicio permanece parada al abrirla.
2. El contador parcial en pausa queda en cero.
3. El tiempo activo total no crece al avanzar el reloj durante la pausa.
4. Una poda preparada no comienza por abrir su pantalla.
5. La orden explícita de comenzar activa el trabajo.
6. Abrir el editor registra la pausa de una poda activa.
7. Dos toques crean una línea durante la pausa.
8. Otra pareja de toques crea una línea independiente.
9. Editar un tramo conserva sus propiedades históricas y los demás tramos.
10. Un extremo fuera de la parcela no sustituye el tramo.
11. El borrado afecta únicamente al tramo seleccionado, sin reanudar.
12. Retomar explícitamente vuelve a activar el trabajo.
13. Si falla el guardado de la edición, se conserva el tramo anterior.
14. Se conserva el comportamiento previo de apertura de otros trabajos.
15. El botón de ampliar abre el editor ampliado y conserva la pausa.
16. El botón de reducir retorna al tamaño habitual del editor.
17. El control de editar activa la edición del tramo seleccionado.
18. Cancelar una edición incompleta conserva las coordenadas guardadas.

Comprobaciones estáticas: sintaxis de todos los JavaScript; manifiesto JSON; identificadores HTML únicos; controles nuevos presentes; recursos locales existentes; claves de almacenamiento idénticas a v9.8.8; ambas capas de satélite configuradas para ampliación desde el nivel 18. Los controles de descarga generados dinámicamente en los informes se contrastaron con la base para no confundirlos con controles ausentes.

Los cambios no migran ni borran datos. La edición de una parra conserva su fecha y operario originales y añade editedAt. Las coordenadas GPS del operario siguen siendo referencia visual y no se incorporan a la poda.

## Limitaciones de la auditoría

No se ha podido ejecutar un navegador gráfico en este entorno. No se acredita una prueba visual ni táctil en Safari. Se debe comprobar en el iPhone: tamaño y legibilidad, retorno desde mapa ampliado, permanencia de Tu posición, selección de líneas, cancelación de edición, recuperación tras cierre y generación de informes. La simulación no sustituye esas pruebas.

La ampliación del satélite mantiene la imagen del nivel 18; no garantiza disponibilidad del servicio ni permite trabajar sin conexión. Pendiente confirmar el fondo en la ubicación real.

## Entrega

ZIP con archivos directamente en la raíz, sin capas GeoJSON, nombres de operarios reales ni registros de trabajo. Se conserva la estética verde, crema, oliva y oro. La animación inicial es indeterminada y no representa un porcentaje de progreso.
