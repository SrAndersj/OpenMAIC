# OpenMAIC para química (fork)

Este fork agrega tres cosas pensadas para clases de química, sobre todo orgánica.

## 1. Estructuras y mecanismos dibujados como los dibuja un químico

Cuando una diapositiva necesita una molécula, una reacción o un mecanismo, el modelo ya no la dibuja con formas o LaTeX: escribe un elemento `chem` con SMILES y el servidor lo dibuja.

- Fórmulas de esqueleto, heteroátomos rotulados con sus H (`OH`, `H2N`), cuñas y líneas punteadas, anillos aromáticos con los dobles enlaces por dentro.
- Cargas formales en círculo, pares libres, δ+ / δ−.
- Flechas curvas de mecanismo: salen de un par libre o de un enlace y llegan a un átomo o al lugar del nuevo enlace. Punta completa = 2 electrones, anzuelo = 1 electrón.
- Flechas de reacción: normal, equilibrio, resonancia y retrosíntesis, con condiciones arriba y abajo.

El modelo decide las flechas: numera los átomos en los SMILES (`[OH-:1]`, `[CH3:2][Br:3]`) y dice de dónde sale y a dónde llega cada flecha. RDKit (WebAssembly) lee los SMILES y calcula las coordenadas; el dibujo es nuestro (`packages/@openmaic/generation/src/chem/`). El resultado queda como una imagen SVG normal en la diapositiva, así que el editor y la exportación a PPTX funcionan igual.

## 2. Mis libros y elegir páginas

- Pon tus PDF en `data/books/` (o en la carpeta que diga `BOOKS_DIR` en `.env.local`). Aparecen en el panel de materiales bajo **Mis libros**.
- Opcional: `data/books/books.json` con títulos bonitos:
  ```json
  [{ "file": "organica.pdf", "title": "Química orgánica", "subject": "Química" }]
  ```
- Al tocar un libro (o al subir un solo PDF) se abre el libro a pantalla completa, con miniaturas a la izquierda. Funciona como la herramienta de recorte: arrastra sobre la página y esa zona queda iluminada (lo demás en sombra). Puedes hacer varios recortes en varias páginas, quitarlos con la ×, o tomar una página completa con su botón. También puedes escribir un rango (`45-52, 60`).
- **Crear la clase con esto** arma un PDF pequeño solo con lo elegido y lo adjunta como material. Las secciones van como imagen (para que las estructuras lleguen como figura) más su texto, para que la IA lo lea.

## 3. Corregir química en una diapositiva

En el encabezado de la clase aparece un botón con un matraz cuando la diapositiva actual tiene dibujos de química. Eliges el dibujo que está mal, escribes qué falla y la IA rehace solo ese dibujo con tu corrección.

## Cómo probarlo en la torre

```bash
git fetch origin
git checkout claude/quimica-openmaic-0hdbri
pnpm install          # trae @rdkit/rdkit
mkdir -p data/books && cp ~/ruta/a/tu-libro.pdf data/books/
pnpm dev
```

Luego: abre el panel de materiales, toca tu libro en **Mis libros**, elige unas páginas de un tema (por ejemplo SN2) y genera la clase.
