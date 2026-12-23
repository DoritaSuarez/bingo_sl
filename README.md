# 🎵 Bingo Musical

Bingo en tiempo real para cientos de personas desde su celular. Suena un fragmento de cada canción por el parlante; cada jugador la marca en su cartón virtual (5x5, centro libre) y presiona **¡BINGO!**. El servidor revisa que las canciones marcadas hayan sonado de verdad.

Probado con **250 jugadores simulados**: todos recibieron cada canción, con una demora típica de 4 ms (máximo 34 ms, sin desconexiones).

## Páginas

| Página | Para quién |
|---|---|
| `/b/<bingo>` (ej. `/b/torre-4`) | Jugadores (celular). Escriben su nombre y reciben su cartón. |
| `/b/<bingo>/pantalla` | Para el proyector/TV: QR para entrar, número de canción, cuenta regresiva, figura y ganadores. |
| `/admin` | Animadores. Eligen el bingo y controlan música, figuras, previa, rifa y ganadores. Pide contraseña. |
| `/` | Lista de bingos para escoger (si hay uno solo, entra directo). |

## Varios bingos al mismo tiempo

En **/admin → 🗂 Bingos** se crean bingos independientes. Por ejemplo, uno por torre, todos jugando a la vez. Cada uno tiene su propio link y QR, sus jugadores, canciones, textos, previa, rifa y pantalla; lo que pasa en uno nunca llega a los otros.

- **Crear**: pon el nombre y elige si empieza vacío o como **copia** de otro bingo. La copia trae canciones, textos, previa y la configuración de la rifa, pero no los jugadores ni las balotas. El título y la franja de arriba toman el nombre nuevo.
- **Contraseñas**: la contraseña principal (`ADMIN_PASSWORD`) entra a todos y es la única que puede crear, renombrar o borrar bingos. Cada bingo puede tener además su **contraseña propia** para el animador de esa torre, que solo le deja ver y manejar ese bingo.
- **Borrar** pide escribir BORRAR. Los celulares conectados ven que el bingo terminó. Se guarda una copia `.bak` en `data/rooms/` por si fue un error.
- Arriba del panel está el selector **Bingo:** para cambiar de uno a otro. Se pueden tener varios paneles abiertos, uno por bingo, cada uno en su computador y con su parlante.

Probado con **dos bingos simultáneos de 200 personas cada uno** (400 en total): sin desconexiones y cada canción llegó en máximo 13 ms.

## Probarlo en tu computador

```bash
npm install
npm start
```

Abre `http://localhost:3000/admin` (contraseña por defecto: `bingo`). En la consola aparece la dirección de tu red local (ej. `http://192.168.0.7:3000`), y el QR la usa automáticamente para que pruebes con celulares conectados a tu mismo WiFi.

Para comprobar que aguanta la carga (usa un servidor de prueba, porque termina la partida y agrega canciones de ejemplo):

```bash
# en otra terminal, con el servidor corriendo
N=250 ADMIN_PASSWORD=bingo npm run loadtest            # primer bingo
N=200 ADMIN_PASSWORD=bingo SLUG=torre-4 npm run loadtest  # un bingo en particular
```

## Publicarlo en internet (para el evento)

Necesitas un hosting que acepte WebSockets. Lo más simple es **Render** o **Railway**:

1. Sube esta carpeta a un repositorio de GitHub.
2. En Render: *New → Web Service* → elige el repo.
   - Build command: `npm install`
   - Start command: `npm start`
3. Variables de entorno:
   - `ADMIN_PASSWORD` = una contraseña tuya (**obligatorio**, si no cualquiera entra al panel con `bingo`).
4. Comparte el link de cada bingo (o el QR de su pantalla).

> ⚠️ El plan gratis de Render "se duerme" después de 15 minutos sin uso y además borra los datos guardados cada vez que el servidor se reinicia o se vuelve a publicar. Para el día del evento conviene el plan pagado más barato (~US$7 el mes, se puede cancelar después), o al menos abrir la página unos minutos antes y **no** volver a publicar durante el juego.

Variables opcionales:

- `PUBLIC_URL`: link público exacto para el QR (si el hosting usa otro dominio).
- `PORT`: puerto (el hosting lo define solo).
- `DATA_DIR`: carpeta donde se guardan los bingos (por defecto `data/`; cada bingo en `data/rooms/<bingo>.json`).
- `MAX_PLAYERS`: tope de inscritos por bingo (por defecto 1000).

> ⚠️ **Bingos creados desde el panel en Render**: el disco de Render se borra en cada reinicio o nueva publicación, así que los bingos creados en el panel desaparecerían. Para conservarlos, agrega un **Disk** en Render (montado por ejemplo en `/var/data`) y pon `DATA_DIR=/var/data`. Si no, el servidor vuelve a arrancar solo con el bingo de `seed.json` (`npm run seed -- torre-4` genera ese archivo desde un bingo guardado).

## Cómo cargar las canciones

En **/admin → Canciones**:

- **Playlist de YouTube / YouTube Music**: pega el link de la playlist (debe ser pública o "no listada") y presiona *Importar*. Los títulos se completan solos.
- **Spotify**: Spotify no permite reproducir ni leer playlists desde otra página sin una cuenta de desarrollador. Lo que sí funciona: en Spotify de escritorio abre la playlist, selecciona todo (Ctrl+A), copia (Ctrl+C) y pega en "Agregar canciones". Se completan los títulos, pero la música la pones tú desde Spotify y en el panel haces clic en la canción que está sonando (lista "Canciones pendientes").
- **A mano**: una canción por línea, `Título - Artista | link de YouTube | 1:05` (el link y el segundo de inicio son opcionales).

Recomendado: **60 a 90 canciones** (mínimo 24). Con pocas, los cartones se parecen y ganan muchos a la vez.

Usa ▶ en la lista para probar cada fragmento y ajustar el **Inicio** (segundo desde donde suena) para que se escuche el coro y no la intro. Algunos videos no se pueden reproducir fuera de YouTube; el panel lo avisa y puedes cambiar el link.

## Previa: karaoke y cuenta regresiva

En **/admin → Previa** configuras la canción para cantar: nombre, link de YouTube, desde qué segundo, duración (30 s) y la letra (un verso por línea). Para sincronizar la letra presiona **⏱ Marcar tiempos**: suena la canción y tocas "Marcar" (o la barra espaciadora) cada vez que empieza un verso. Con **▶ Probar con letra** revisas cómo quedó.

El día del evento, en la pestaña **Juego**:

1. **🎤 ¡Prepárate, vamos a cantar!**: los celulares y la pantalla muestran el mensaje. A los 4 segundos suena la canción y la letra avanza al ritmo de la música.
2. **⏱ Cuenta regresiva y empezar**: "El bingo empieza en 5… 4…". Al llegar a cero se reparten los cartones solos.

El título del evento y el mensaje de bienvenida se cambian en **Ajustes**.

## Rifa

En **/admin → Rifa** pones el premio y el rango de balotas (por ejemplo del 1 al 50) y presionas **Abrir rifa**.

- En los celulares aparece el botón **🎟 Rifa**. La persona marca **YA PAGUÉ MI CUOTA**, presiona **Seguir** y escoge una balota libre o toca **🎲 Escoger al azar**. Es una balota por persona y nadie puede tomar una que ya está ocupada.
- La casilla es solo una declaración: verifica el pago antes de entregar el premio. Desde el panel puedes **liberar** la balota de alguien.
- **🎉 Rifar ahora** cierra la inscripción. En los celulares y en la pantalla los números giran 6 segundos y sale la balota ganadora con el nombre; a quien ganó le aparece "¡GANASTE!".
- Puedes rifar varias veces (cambia el premio antes de cada una) y nunca se repite ganador. **Reiniciar rifa** borra todas las balotas.

## Durante el juego

1. Conecta el computador del panel al parlante. Abre `/pantalla` en el proyector.
2. La gente escanea el QR y escribe su nombre. Si cierran la página o se les corta la conexión, al volver siguen con el mismo cartón.
3. **Empezar partida**: cada jugador recibe un cartón distinto.
4. Elige la figura: *Línea*, *Cuatro esquinas*, *Cartón lleno* o *Figura especial* (la dibujas tú). Puedes cambiarla en medio de la partida, por ejemplo primero Línea y después Cartón lleno.
5. **▶ Siguiente canción al azar**: suena durante 10 segundos (se puede cambiar en Ajustes) y los celulares muestran la cuenta regresiva.
6. Cuando alguien canta BINGO, el sistema revisa que **marcó** las casillas y que esas canciones **ya sonaron**. Si es válido aparece en Ganadores, en la pantalla y en todos los celulares. Si es falso, ese jugador espera 20 segundos para volver a cantar.

En **Ajustes** puedes activar que se muestre el título de cada canción cuando termina el fragmento (más fácil), o dejarlo oculto para que reconozcan la canción de oído.

## Notas técnicas

- Node.js + Express + Socket.IO, todo en un solo proceso y en memoria, con guardado en disco cada segundo. 200 jugadores es poca carga: el envío de cada canción pesa menos de 1 KB por celular.
- Las marcas se guardan en el servidor; el BINGO se valida en el servidor (no se puede hacer trampa desde el celular).
- Límite de mensajes por conexión y bloqueo tras un BINGO falso para frenar a quienes aprietan el botón sin parar.
