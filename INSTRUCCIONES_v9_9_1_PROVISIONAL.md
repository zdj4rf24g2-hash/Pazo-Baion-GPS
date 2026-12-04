# PAZO BAION GPS — Beta v9.9.1 provisional
**Base:** PAZO_BAION_GPS_BETA_v9_9_0.zip · **Fecha:** 04/12/2026

## Instrucciones de implementación autorizadas
1. **Tiempos:** distinguir trabajo efectivo, pausa y total transcurrido en el registro, la ficha y los informes. Un intervalo técnico pendiente de confirmar no se suma al trabajo efectivo ni a la pausa. El total transcurrido incluye el intervalo registrado sin confirmar; mostrarlo como tal en el PDF. Conservar los tiempos originales. Permitir trabajar sin GPS fiable y no sumar distancias de coordenadas descartadas ni unir artificialmente recorridos separados por pérdidas de señal. Guardar periódicamente el tiempo de trabajo aunque no lleguen posiciones válidas.
2. **Interrupciones:** diferenciar interrupción técnica y pausa voluntaria. Solicitar confirmación clara de los minutos realmente trabajados (0, T o duración parcial). Conservar el intervalo pendiente si se cancela; guardar la confirmación antes de recuperar el seguimiento. No contar la interrupción técnica como una parada voluntaria. Mantener compatibilidad con los eventos históricos.
3. **GPS:** agrupar avisos de fiabilidad en la ficha; evitar el aviso de precisión repetido en el PDF. Mostrar que se trabaja sin GPS fiable si es el caso. No inventar coordenadas ni permitir que un inicio voluntario con GPS deficiente valide posiciones rechazadas.
4. **Viento:** consultar automáticamente al comenzar y cada 30 minutos, evitando duplicidades incluso tras peticiones manuales o de finalización. Reintentar una consulta fallida después de dos minutos. Usar el centro aproximado de la parcela, no la ubicación ajena del terminal. Identificar hora del modelo, fuente Open-Meteo y carácter estimado; no presentar el dato como medición local ni como garantía de seguridad de aplicación.
5. **Mapas de informes:** ampliar el mapa de la ficha y el PDF. Mantener los límites disponibles y recorridos registrados con contraste suficiente. Generar en los PDF ortofotografía PNOA (IGN) de la parcela, con superposición de sus geometrías y recorridos reales; conservar orientación y proporciones. Fuente y leyenda visibles. Si el servicio no responde o falla la exportación de imagen, generar el croquis vectorial proporcional ampliado, indicando que la ortofoto no está disponible. No simular una ortofoto ni inventar líneas.

## Ajustes vinculados ya autorizados
- Ficha de trabajo: desplazamiento vertical de todo el contenido, sin recuadro inferior independiente; botón de ampliación dentro del mapa y perímetro visible incluso sin recorridos válidos.
- Informe diario de poda: evitar solapamiento de jornada/operario, separar leyenda, corregir deformación del croquis, incorporar ortofoto con las líneas de la jornada cuando se pueda obtener. En esta provisional todavía no se incorporan las líneas de otras jornadas ni el inventario de parras pendientes.
- En indicadores de trabajo, permitir que el texto ocupe varias líneas; no se ha cambiado el centrado automático del mapa en trabajo, expresamente aplazado hasta la comprobación presencial.

## Criterios de aceptación
- Comprobar trabajo voluntario con GPS deficiente, pausa, interrupción técnica, confirmación parcial/total/cero y recuperación con señal fiable; distancia nula sin puntos válidos, sin conexiones artificiales entre partes.
- Comparar tiempos entre contador, ficha, PDF y eventos. El tiempo sin confirmar se distingue del trabajo y de las pausas.
- Confirmar una consulta meteorológica inicial y una tras 30 minutos; la localización consultada debe corresponder a la parcela y los datos identificarse como estimación.
- Abrir ficha en iPhone: comprobar desplazamiento completo, perímetro, ampliación y retorno.
- Generar PDF provisional y definitivo de prueba, y diario de poda, con red y sin red. Verificar tamaño, orientación, superposición, fuente y croquis de respaldo. No validar la carga real de PNOA hasta verla funcionar en el terminal.

## Fuera de esta entrega provisional
Las demás mejoras autorizadas durante las pruebas de la v9.9.0 no se dan por ejecutadas: edición/borrado múltiple y precisión táctil de poda, descarga offline de cartografía, correcciones de selección y pantalla completa, iconos vacíos, numeración al inicio efectivo, eliminación de la pantalla independiente de calibración, incidencias con GPS e iconos por tipo, recuento acumulado de poda, y demás ajustes anotados. La edición de nombres de maquinaria ya funcionaba; no se cambia su modelo de datos. No se modifica la aplicación publicada ni se sustituye la base. No se incorpora ninguna parcela, trabajo, copia JSON ni dato real al ZIP.
