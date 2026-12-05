# Éter Work

Proyectos y tareas en equipo, con inicio de sesión con Google y cambios en tiempo real.

- **Sitio:** HTML, CSS y JavaScript sin paso de compilación (`index.html`, `styles.css`, `app.js`).
- **Datos y acceso:** Supabase (Postgres con seguridad por fila, Auth con Google y Realtime).
- **Publicación:** Netlify, desde este repositorio.

## Cómo funciona el acceso

- Entra cualquiera con Google, pero **solo ve lo que se le invitó**. Sin invitación aparece "Aún no tienes acceso".
- **Administrador** (tabla `app_admins`): crea proyectos. Quien crea un proyecto es su **Propietario**.
- **Propietario:** invita por correo, cambia roles, quita personas, renombra y elimina el proyecto.
- **Colaborador:** crea, edita, mueve y elimina tareas.
- **Lector:** solo ve.
- Al invitar a un correo, la persona entra con Google usando ese mismo correo y el proyecto aparece en su cuenta.

Las reglas están en `supabase/migrations/001_esquema_inicial.sql` y se aplican en la base de datos, no en el navegador.

## Configuración pendiente (una sola vez)

1. **Administrador:** en el editor SQL de Supabase:
   `insert into public.app_admins (email) values ('tu-correo@gmail.com');`
2. **Google:** en Google Cloud Console crea un ID de cliente OAuth (tipo "Aplicación web") y pega el ID y el secreto en
   Supabase → Authentication → Sign In / Providers → Google. Copia la "Callback URL" que muestra Supabase y agrégala en
   Google Cloud como "URI de redireccionamiento autorizado".
3. **URLs de Supabase:** en Authentication → URL Configuration, pon la URL de Netlify en "Site URL" y también en "Redirect URLs".

## Claves

`config.js` contiene la URL del proyecto y la clave *publishable*, que está pensada para ir en el navegador.
Nunca subas la clave `service_role` ni el secreto de Google a este repositorio.
