-- Éter Work: proyectos, miembros con rol, tareas, invitaciones por correo y seguridad por fila.
-- Ya aplicada en el proyecto de Supabase. Se guarda aquí como referencia y para recrearlo.

create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;

-- Administradores: solo ellos pueden crear proyectos. Sin políticas: no se lee desde el cliente.
create table public.app_admins (
  email text primary key check (email = lower(email))
);
alter table public.app_admins enable row level security;
revoke all on public.app_admins from anon, authenticated;

create table public.projects (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 80),
  color text not null default '#8B6CFF' check (color ~ '^#[0-9A-Fa-f]{6}$'),
  owner_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table public.project_members (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  email text not null check (email = lower(email) and email like '%_@_%'),
  user_id uuid references auth.users(id) on delete set null,
  full_name text,
  avatar_url text,
  role text not null check (role in ('owner','editor','viewer')),
  created_at timestamptz not null default now()
);
create unique index project_members_project_email_key on public.project_members (project_id, email);
create index project_members_user_id_idx on public.project_members (user_id);

create table public.tasks (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  title text not null default '' check (char_length(title) <= 200),
  status text not null default 'todo' check (status in ('todo','prog','rev','done')),
  assignee_member_id uuid references public.project_members(id) on delete set null,
  due_date date,
  notes text not null default '' check (char_length(notes) <= 10000),
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index tasks_project_id_idx on public.tasks (project_id);
create index tasks_assignee_idx on public.tasks (assignee_member_id);

alter table public.projects enable row level security;
alter table public.project_members enable row level security;
alter table public.tasks enable row level security;

-- Funciones auxiliares en un esquema que la API no expone.
create function private.current_email() returns text
language sql stable security definer set search_path = '' as $$
  select lower(u.email) from auth.users u where u.id = (select auth.uid())
$$;

create function private.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.app_admins a where a.email = private.current_email())
$$;

create function private.is_member(pid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.project_members m
                 where m.project_id = pid and m.user_id = (select auth.uid()))
$$;

create function private.can_edit(pid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.project_members m
                 where m.project_id = pid and m.user_id = (select auth.uid())
                   and m.role in ('owner','editor'))
$$;

create function private.is_owner(pid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.project_members m
                 where m.project_id = pid and m.user_id = (select auth.uid())
                   and m.role = 'owner')
$$;

revoke all on function private.current_email(), private.is_admin(), private.is_member(uuid),
  private.can_edit(uuid), private.is_owner(uuid) from public, anon;
grant execute on function private.current_email(), private.is_admin(), private.is_member(uuid),
  private.can_edit(uuid), private.is_owner(uuid) to authenticated;

-- Al crear un proyecto, su propietario queda como miembro con rol owner.
create function private.add_owner_member() returns trigger
language plpgsql security definer set search_path = '' as $$
declare u auth.users%rowtype;
begin
  select * into u from auth.users where id = new.owner_id;
  insert into public.project_members (project_id, email, user_id, full_name, avatar_url, role)
  values (new.id, lower(u.email), u.id,
          coalesce(u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name'),
          coalesce(u.raw_user_meta_data->>'avatar_url', u.raw_user_meta_data->>'picture'),
          'owner');
  return new;
end $$;
revoke all on function private.add_owner_member() from public, anon, authenticated;
create trigger projects_add_owner after insert on public.projects
  for each row execute function private.add_owner_member();

-- La persona asignada debe pertenecer al mismo proyecto; se actualiza la fecha de cambio.
create function private.tasks_before_write() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.updated_at := now();
  if new.assignee_member_id is not null and not exists (
    select 1 from public.project_members m
    where m.id = new.assignee_member_id and m.project_id = new.project_id
  ) then
    raise exception 'La persona asignada no pertenece al proyecto';
  end if;
  return new;
end $$;
revoke all on function private.tasks_before_write() from public, anon, authenticated;
create trigger tasks_before_write before insert or update on public.tasks
  for each row execute function private.tasks_before_write();

-- Las políticas de projects
create policy projects_select on public.projects for select to authenticated
  using (owner_id = (select auth.uid()) or private.is_member(id));
create policy projects_insert on public.projects for insert to authenticated
  with check (owner_id = (select auth.uid()) and private.is_admin());
create policy projects_update on public.projects for update to authenticated
  using (private.is_owner(id))
  with check (private.is_owner(id) and owner_id = (select auth.uid()));
create policy projects_delete on public.projects for delete to authenticated
  using (private.is_owner(id));

-- Las políticas de miembros: solo el propietario invita, cambia roles y quita personas.
create policy members_select on public.project_members for select to authenticated
  using (private.is_member(project_id));
create policy members_insert on public.project_members for insert to authenticated
  with check (private.is_owner(project_id) and role in ('editor','viewer'));
create policy members_update on public.project_members for update to authenticated
  using (private.is_owner(project_id) and role <> 'owner')
  with check (private.is_owner(project_id) and role in ('editor','viewer'));
create policy members_delete on public.project_members for delete to authenticated
  using (private.is_owner(project_id) and role <> 'owner');

-- Las políticas de tareas: ven los miembros, editan propietario y colaboradores.
create policy tasks_select on public.tasks for select to authenticated
  using (private.is_member(project_id));
create policy tasks_insert on public.tasks for insert to authenticated
  with check (private.can_edit(project_id));
create policy tasks_update on public.tasks for update to authenticated
  using (private.can_edit(project_id)) with check (private.can_edit(project_id));
create policy tasks_delete on public.tasks for delete to authenticated
  using (private.can_edit(project_id));

-- Permisos por columna: el cliente solo toca lo que necesita.
revoke all on public.projects, public.project_members, public.tasks from anon, authenticated;
grant select, delete on public.projects, public.project_members, public.tasks to authenticated;
grant insert (name, color, owner_id) on public.projects to authenticated;
grant update (name, color) on public.projects to authenticated;
grant insert (project_id, email, role) on public.project_members to authenticated;
grant update (role) on public.project_members to authenticated;
grant insert (project_id, title, status, assignee_member_id, due_date, notes) on public.tasks to authenticated;
grant update (title, status, assignee_member_id, due_date, notes) on public.tasks to authenticated;

-- Funciones que llama la app.
-- Al iniciar sesión: une al usuario con las invitaciones hechas a su correo y refresca nombre y foto.
create function public.claim_invites() returns void
language plpgsql security definer set search_path = '' as $$
declare u auth.users%rowtype;
begin
  select * into u from auth.users where id = (select auth.uid());
  if u.id is null or u.email_confirmed_at is null then return; end if;
  update public.project_members m set
    user_id = u.id,
    full_name = coalesce(u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name', m.full_name),
    avatar_url = coalesce(u.raw_user_meta_data->>'avatar_url', u.raw_user_meta_data->>'picture', m.avatar_url)
  where m.email = lower(u.email) and (m.user_id is null or m.user_id = u.id);
end $$;
revoke all on function public.claim_invites() from public, anon;
grant execute on function public.claim_invites() to authenticated;

create function public.me() returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', (select auth.uid()), 'email', private.current_email(),
                            'is_admin', private.is_admin())
$$;
revoke all on function public.me() from public, anon;
grant execute on function public.me() to authenticated;

-- Tiempo real para que todos vean los cambios al instante.
alter publication supabase_realtime add table public.projects, public.project_members, public.tasks;

-- Para nombrar al administrador (cambia el correo por el tuyo de Google):
--   insert into public.app_admins (email) values ('tu-correo@gmail.com');
