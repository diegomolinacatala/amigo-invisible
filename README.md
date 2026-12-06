# Amigo invisible · rescate

Página para arreglar un sorteo de amigo invisible cuando a alguien no le llegó el correo, sin repetirlo y sin que nadie tenga que saberlo todo.

1. Cada persona toca su nombre en el árbol de la familia y marca a quién le ha tocado, o «No lo sé» (y elige un PIN de 4 números).
2. Cuando han contestado todos, quien no lo sabía vuelve a entrar, pone su PIN y ve a quién le toca: la persona que nadie ha marcado.

## Privacidad

- La pareja «quién → a quién» no se guarda nunca: cada respuesta solo marca «ha contestado» en una persona y «ya tiene quien le regale» en otra, y reescribe todas las filas a la vez para que no se puedan emparejar por orden.
- Las tablas están en el esquema privado `amigo` de Supabase, que la API no expone. La página solo puede llamar a `ai_state`, `ai_submit` y `ai_reveal`, y solo con el código secreto del enlace (`?k=…`).
- La clave de `config.js` es la *publishable* de Supabase: es pública por diseño.

## Montaje

1. Pegar `sql/schema.sql` y después los participantes y el código (no están en el repo) en el SQL Editor de Supabase y ejecutar. Volver a ejecutarlo reinicia el juego.
2. GitHub Pages sirve la rama `main`.
3. Al terminar: `drop function public.ai_state(text), public.ai_submit(text, text, text, text), public.ai_reveal(text, text, text); drop schema amigo cascade;`
