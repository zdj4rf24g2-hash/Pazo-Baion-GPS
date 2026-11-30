# PAZO BAION GPS · BETA v9.8.9

Versión de prueba del 30 de noviembre de 2026, basada en la Beta v9.8.8.

## Cambios de esta versión

- Botones de poda más compactos, indicadores más legibles y mayor espacio para el mapa.
- Abrir una poda pendiente conserva su pausa. Solo Comenzar poda o Retomar poda activan el reloj. En poda, Total cuenta el tiempo activo; Tramo/parada muestra cero durante la pausa.
- Pulsa Ampliar mapa (⛶) en el mapa GPS de poda: abre el mapa de marcado ampliado. Si estabas trabajando se registra la pausa, y no se reanuda al volver. Tu posición permanece visible cuando el GPS está disponible.
- Puedes usar Marcar tramos podados durante la pausa. Dos toques guardan una parra independiente. Para corregirla, pulsa Editar / borrar parra, toca su línea y elige Editar extremos o Quitar tramo. La edición solicita un nuevo comienzo y un nuevo fin, mantiene fecha y operario y permite cancelar antes de sustituir el tramo.
- Reducir mapa devuelve la vista habitual del editor; la flecha superior vuelve al trabajo. Guardar avance conserva la ficha y permite cambiar de parcela. Finalizar poda de la parcela cierra toda la parcela.
- El satélite utiliza imágenes hasta el nivel 18 y las amplía hasta zoom visual 22. La nitidez queda limitada por la imagen de origen. No aporta imágenes sin conexión ni garantiza disponibilidad del proveedor.
- La pantalla inicial muestra tres puntos animados en tonos oliva y oro, sin añadir esperas artificiales. Respeta la preferencia de movimiento reducido.
- Se mantiene la compatibilidad de vértices consecutivos duplicados de v9.8.8. No se cambian claves de almacenamiento ni se incluyen datos reales.

## Operario del terminal

Al abrir la aplicación por primera vez, guarda el nombre del operario. A partir de ese momento aparece en la pantalla de carga y se utiliza para las nuevas intervenciones. Puedes sustituirlo desde **Operario del terminal → Cambiar**. Los registros anteriores conservan el nombre con el que se guardaron.

## Marcar la poda

1. Selecciona la parcela, elige **Poda** y pulsa **Comenzar poda** o **Retomar poda**. Se usa el operario del terminal y se abre directamente el registro de poda.
2. Abre **Marcar tramos podados**. Toca el comienzo y después el fin de la parra o de la parte trabajada. El segundo toque guarda una raya independiente. El siguiente toque inicia otra.
3. **Guardar avance** archiva los tramos y el tiempo de esta intervención, deja la parcela en curso y permite cambiar de parcela.
4. Al volver a elegir **Poda** en esa parcela, se abre su ficha pendiente. El mapa distingue los tramos de la jornada de los tramos anteriores.
5. **Finalizar poda de la parcela** confirma el cierre de toda la parcela. Desde su informe puedes elegir otra parcela y continuar con el mismo operario.

También puedes abrir el mapa de poda desde **Resumen**. La app conserva el tiempo trabajado hasta que se abre el mapa y guarda el avance del reloj cada 15 segundos mientras la sesión de poda está activa en primer plano. Al pasar a segundo plano, el reloj queda en pausa. Pulsa **Retomar poda** para seguir contando al volver. Si el navegador se cierra de forma abrupta, al volver se recupera el último guardado disponible.

El punto azul muestra tu posición en directo si concedes permiso de ubicación. El botón de centrar te lleva a ese punto. La posición del operario se usa solo como referencia visual durante la poda y queda fuera de las fichas, las copias y los informes.

En el mapa, el comienzo se marca con un punto verde y el fin con uno ocre. Puedes borrar un comienzo antes del segundo toque o elegir un tramo guardado y quitarlo.

## Ficha de poda de la parcela

La ficha y el PDF de una parcela muestran **Jornadas de poda** con el total y las fechas. Cada día con tiempo de trabajo o con un tramo fechado cuenta una vez, aunque haya varias intervenciones. Consultar la ficha o cerrar una parcela sin actividad adicional conserva el total anterior.

## Informe diario

En **Historial → Informe diario de poda**, elige la fecha y el operario. La vista y el PDF reúnen todas las parcelas en las que trabajó ese día. Incluyen un croquis por parcela, los tramos de ese operario, su tiempo activo registrado y el estado de cada parcela al cierre de la fecha consultada.

Las superficies y líneas antiguas siguen en la ficha de parcela. Los tramos anteriores que carecen de fecha u operario propios se consultan en esa ficha.

## Copias y trabajos con maquinaria

- La copia JSON elige la revisión más reciente disponible de cada ficha y da prioridad a un cierre ya confirmado. Si un almacén queda inaccesible, se exportan los datos que se puedan leer y se identifica el apartado que falta.
- Al restaurar, las listas de la copia se añaden a las locales. Se recupera el conjunto activo de la copia si el terminal no tiene otro mapa activo que deba conservarse. Cada conjunto mantiene sus capas asociadas.
- En trabajos con maquinaria, la configuración elegida queda registrada al comenzar o reanudar el trabajo. Las fichas y los PDF muestran las configuraciones de cada jornada que se hayan guardado. Los datos ausentes en jornadas históricas aparecen como «Sin dato».

## Instalación y prueba

- Antes de actualizar, guarda la copia completa desde **Historial → engranaje → Exportar copia completa (JSON)**.
- Descomprime y sube los 11 archivos de la raíz a la rama publicada del mismo repositorio. Abre la aplicación desde el mismo sitio para acceder a sus datos locales.
- En Safari de iPhone, guarda un nombre de prueba y cierra y abre la app para comprobar que sigue seleccionado. Empieza una poda, marca dos parras contiguas con cuatro toques, guarda el avance y retoma la parcela desde el historial. Repite en otra fecha y consulta **Jornadas de poda**. Genera el informe diario y comprueba la descarga del PDF.
