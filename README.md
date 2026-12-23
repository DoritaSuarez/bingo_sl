# 🎵 Bingo y Pachanga

Bingos musicales, rifas y karaokes en tiempo real para cientos de vecinos desde su celular. Cada evento es independiente y pueden correr varios a la vez.

Probado con **dos bingos simultáneos de 200 personas cada uno** (400 en total): todas las canciones llegaron a todos, en máximo 39 ms, sin desconexiones.

## Páginas

| Página | Para quién |
|---|---|
| `/` | **El link para los vecinos.** Escriben su nombre una vez y ven todos los eventos abiertos. |
| `/b/<evento>` | Link directo a un evento (bingo, rifa o karaoke). |
| `/b/<evento>/pantalla` | Para el proyector/TV de ese evento. |
| `/admin` | Panel de los animadores. Pide contraseña. |

## El panel (/admin)

1. **Eventos abiertos**: al entrar ves el link y el QR para los vecinos, los botones **🎵 Nuevo bingo · 🎟 Nueva rifa · 🎤 Nuevo karaoke** y las tarjetas de los eventos abiertos con su estado. Los cerrados quedan abajo, en "Eventos cerrados".
2. **Crear**: un formulario con lo necesario para ese tipo de evento. En el bingo pegas **el link de la playlist ahí mismo**. Al presionar "Crear" se abre directo el panel para manejarlo.
3. **Manejar un evento**: solo los controles de ese evento. Arriba están **⚙ Ajustes** (canciones, textos, contraseña, cerrar o borrar), **Pantalla ↗**, **Vista vecino ↗** y **Copiar link**.

### Bingo
- **Canciones**:
  - **Spotify**: playlist o álbum público. Suena sola una muestra de 30 segundos de cada canción (máximo 100 por playlist). Las canciones sin muestra quedan para ponerlas a mano.
  - **YouTube / YouTube Music**: playlist pública o "no listada". Suena desde el reproductor del panel.
  - También se puede copiar la lista de otro bingo o pegar canciones a mano.
- **⏱ Cuenta regresiva y empezar** reparte los cartones. **▶ Siguiente canción al azar** hace sonar el fragmento y los celulares muestran la cuenta regresiva.
- Figuras: línea, cuatro esquinas, cartón lleno o una figura dibujada. El servidor valida cada BINGO: las casillas deben estar marcadas y esas canciones deben haber sonado.
- Recomendado: 60 a 100 canciones (mínimo 24).

### Rifa
- Premio y rango de balotas. La inscripción queda abierta al crearla.
- El vecino marca **YA PAGUÉ MI CUOTA**, presiona **Seguir** y escoge una balota o pide una al azar. Es una por persona y no se repiten.
- **🎉 Rifar ahora**: los números giran 6 segundos en los celulares y la pantalla, y a quien ganó le aparece "¡GANASTE!". Se puede rifar varias veces sin repetir ganador.
- La casilla es solo la palabra del vecino: verifica el pago antes de entregar el premio.

### Karaoke
- Una lista de canciones, cada una con su letra. En ⚙ Ajustes, **⏱ Marcar tiempos** hace sonar la canción y tocas "Marcar" (o la barra espaciadora) cuando empieza cada verso.
- **▶ Cantar**: los celulares y la pantalla muestran "¡Prepárate!". A los 4 segundos suena la canción y la letra avanza al ritmo.

### Contraseñas
- La **principal** (`ADMIN_PASSWORD`) entra a todo y es la única que crea, duplica o borra eventos.
- Cada evento puede tener una **contraseña propia** para su animador, que solo le deja manejar ese evento.

## Probarlo en tu computador

```bash
npm install
npm start
```

Abre `http://localhost:3000/admin` (contraseña por defecto: `bingo`). En la consola aparece el link para la red local (ej. `http://192.168.0.7:3000/`), que es el que usan los QR para que pruebes con celulares en tu mismo WiFi.

Prueba de carga (contra un servidor de prueba, porque termina la partida del bingo):

```bash
N=200 ADMIN_PASSWORD=bingo SLUG=torre-4 npm run loadtest
```

## Publicarlo en internet

Necesitas un hosting que acepte WebSockets, por ejemplo **Render**:

1. Sube esta carpeta a GitHub.
2. En Render: *New → Web Service* → elige el repo. Build: `npm install` · Start: `npm start`.
3. Variable `ADMIN_PASSWORD` con una contraseña tuya (**obligatorio**).
4. Comparte el link principal (`/`) o su QR, que aparece en el panel.

> ⚠️ **Guardar los datos en Render**: el disco normal de Render se borra en cada reinicio o publicación, así que se perderían los eventos creados en el panel y los participantes. Agrega un **Disk** (por ejemplo en `/var/data`) y pon `DATA_DIR=/var/data`. Si no, el servidor arranca solo con el bingo de `seed.json` (se genera con `npm run seed -- torre-4`). El plan gratis además "se duerme" tras 15 minutos sin uso; para el evento conviene el plan Starter.

Variables opcionales: `PUBLIC_URL` (link público exacto para los QR), `PORT`, `DATA_DIR` (por defecto `data/`), `MAX_PLAYERS` (tope por evento, 1000).

## Notas técnicas

- Node.js + Express + Socket.IO en un solo proceso. Cada evento usa su propio canal (`/b/<evento>` para los vecinos y `/admin/<evento>` para el panel) y se guarda en `data/rooms/<evento>.json`. Los vecinos se guardan en `data/people.json`.
- La lectura de Spotify usa la página pública "para insertar" de cada playlist, no una API oficial: si Spotify la cambia, puede dejar de funcionar. Las playlists de YouTube se leen con el reproductor del panel.
- Las marcas, los BINGOs y las balotas se validan en el servidor. Hay un límite de mensajes por conexión y un bloqueo de 20 s tras un BINGO falso.
- Al actualizar desde la versión anterior, la rifa y la previa que estaban dentro de un bingo se convierten solas en un evento de rifa y otro de karaoke.
