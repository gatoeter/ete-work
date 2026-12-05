(function(){
'use strict';

/* ---------- Conexión ---------- */
var CFG=window.ETER_CONFIG;
var sb=window.supabase.createClient(CFG.url,CFG.key,{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:true,flowType:'pkce'}});

var STATUSES=[{id:'todo',label:'Por hacer'},{id:'prog',label:'En curso'},{id:'rev',label:'En revisión'},{id:'done',label:'Hecho'}];
var ROLE={owner:'Propietario',editor:'Colaborador',viewer:'Lector'};
var PCOL=['#8B6CFF','#5B8CFF','#E0A24A','#C76BFF','#4FD1A0','#FF6F91'];
var NOTE_ICON='<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M3 4h10M3 8h10M3 12h6"/></svg>';
var LS_ACTIVE='eterwork-active';

function $(id){return document.getElementById(id);}
function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
function lsGet(k){try{return localStorage.getItem(k);}catch(e){return null;}}
function lsSet(k,v){try{localStorage.setItem(k,v);}catch(e){}}

var board=$('boardView'), drawer=$('drawer'), teamPanel=$('teamPanel'), menu=$('menu');

/* ---------- Estado ---------- */
var ME=null, INFO={is_admin:false};
var projects=[], members=[], tasks=[];
var activeId=lsGet(LS_ACTIVE)||null, openId=null, teamOpen=false, menuTask=null;
var appShown=false, started=null, channel=null, reloadTimer=null;
var pend={}, timers={}, projTimer=null;

/* ---------- Avisos ---------- */
var toastTimer=null;
function toast(msg,isErr){
  var t=$('toast'); t.textContent=msg; t.className='toast'+(isErr?' err':''); t.hidden=false;
  clearTimeout(toastTimer); toastTimer=setTimeout(function(){t.hidden=true;},4500);
}
function friendly(err){
  if(!err) return '';
  if(err.code==='42501'||/row-level security|permission denied/i.test(err.message||'')) return 'No tienes permiso para hacer esto.';
  if(err.code==='23505') return 'Esa persona ya está en el proyecto.';
  if(err.code==='23514') return 'El dato no es válido.';
  return err.message||'Error desconocido.';
}
function flash(el){
  el.textContent='Guardado'; el.classList.add('on'); clearTimeout(el._t);
  el._t=setTimeout(function(){el.classList.remove('on');},1400);
}
function saving(){var e=$('dSaved'); e.textContent='Guardando…'; e.classList.add('on');}

/* ---------- Pantallas de entrada ---------- */
function showGate(which){
  appShown=false; $('app').hidden=true; $('gate').hidden=false;
  $('gLoading').hidden=which!=='loading';
  $('gLogin').hidden=which!=='login';
  $('gNoAccess').hidden=which!=='noaccess';
  if(which==='noaccess') $('gMail').textContent=ME&&ME.email?ME.email:'';
}
function showApp(){
  appShown=true; $('gate').hidden=true; $('app').hidden=false; render();
}
$('googleBtn').addEventListener('click',async function(){
  var b=this; b.disabled=true; $('gErr').textContent='';
  var r=await sb.auth.signInWithOAuth({provider:'google',options:{redirectTo:location.origin+location.pathname}});
  if(r.error){$('gErr').textContent='No se pudo iniciar sesión: '+r.error.message; b.disabled=false;}
});
$('gOut').addEventListener('click',function(){sb.auth.signOut();});
$('signOutBtn').addEventListener('click',function(){sb.auth.signOut();});
$('gRetry').addEventListener('click',async function(){
  showGate('loading');
  await sb.rpc('claim_invites'); await reload();
  if(projects.length||INFO.is_admin) showApp(); else showGate('noaccess');
});

/* ---------- Sesión ---------- */
function onSession(session){
  if(!session){
    started=null; ME=null; stopRealtime(); projects=[];members=[];tasks=[];
    showGate('login'); $('googleBtn').disabled=false; return;
  }
  if(started===session.user.id) return;
  started=session.user.id; ME=session.user;
  setTimeout(start,0);
}
sb.auth.onAuthStateChange(function(_e,s){onSession(s);});
sb.auth.getSession().then(function(r){onSession(r.data.session);});

async function start(){
  showGate('loading');
  var c=await sb.rpc('claim_invites'); if(c.error) console.warn('claim_invites',c.error.message);
  var me=await sb.rpc('me'); if(me.data) INFO=me.data;
  var ok=await reload();
  subscribe();
  if(!ok&&!projects.length){showGate('login'); $('gErr').textContent='No se pudieron cargar los datos. Intenta de nuevo.'; return;}
  if(!projects.length&&!INFO.is_admin) showGate('noaccess'); else showApp();
}

/* ---------- Datos y tiempo real ---------- */
async function reload(){
  var res=await Promise.all([
    sb.from('projects').select('*').order('created_at'),
    sb.from('project_members').select('*').order('created_at'),
    sb.from('tasks').select('*').order('created_at')
  ]);
  var bad=res.filter(function(r){return r.error;})[0];
  if(bad){toast('No se pudieron cargar los datos: '+friendly(bad.error),true); return false;}
  projects=res[0].data; members=res[1].data; tasks=res[2].data;
  Object.keys(pend).forEach(function(id){var t=byId(tasks,id); if(t) Object.assign(t,pend[id]);});
  if(!projects.some(function(p){return p.id===activeId;})) activeId=projects.length?projects[0].id:null;
  if(appShown) render();
  else if(started&&(projects.length)&&!$('gate').hidden&&$('gLoading').hidden) showApp();
  return true;
}
function scheduleReload(){clearTimeout(reloadTimer); reloadTimer=setTimeout(reload,180);}
function subscribe(){
  stopRealtime();
  channel=sb.channel('eter-work');
  ['projects','project_members','tasks'].forEach(function(tb){
    channel.on('postgres_changes',{event:'*',schema:'public',table:tb},scheduleReload);
  });
  channel.subscribe();
}
function stopRealtime(){if(channel){sb.removeChannel(channel); channel=null;}}

/* ---------- Consultas locales ---------- */
function byId(list,id){for(var i=0;i<list.length;i++){if(list[i].id===id) return list[i];}return null;}
function P(){return byId(projects,activeId);}
function membersOf(pid){return members.filter(function(m){return m.project_id===pid;});}
function tasksOf(pid){return tasks.filter(function(t){return t.project_id===pid;});}
function myRole(pid){
  var m=members.filter(function(x){return x.project_id===pid&&ME&&x.user_id===ME.id;})[0];
  return m?m.role:null;
}
function canEdit(){var p=P(); if(!p) return false; var r=myRole(p.id); return r==='owner'||r==='editor';}
function isOwner(){var p=P(); return !!p&&myRole(p.id)==='owner';}
function T(id){return byId(tasks,id);}
function mName(m){return m?(m.full_name||m.email.split('@')[0]):'';}

/* ---------- Utilidades de tarjeta ---------- */
function initials(n){
  var w=String(n||'').trim().split(/\s+/).filter(Boolean);
  if(!w.length) return '–';
  return (w[0][0]+(w[1]?w[1][0]:'')).toUpperCase();
}
function hue(n){var h=0;for(var i=0;i<n.length;i++){h=(h*31+n.charCodeAt(i))%360;}return h;}
function avatar(m,big){
  var cls='av'+(big?' lg':'');
  if(!m) return '<span class="'+cls+' none" title="Sin asignar">–</span>';
  var img=(m.avatar_url&&/^https:\/\//.test(m.avatar_url))?'<img class="av-img" src="'+esc(m.avatar_url)+'" alt="" referrerpolicy="no-referrer">':'';
  return '<span class="'+cls+'" style="background:hsl('+hue(m.email)+' 52% 42%)">'+esc(initials(mName(m)))+img+'</span>';
}
document.addEventListener('error',function(e){
  if(e.target&&e.target.classList&&e.target.classList.contains('av-img')) e.target.remove();
},true);
function dueInfo(t){
  if(!t.due_date) return {text:'Sin fecha',cls:'none'};
  var a=t.due_date.split('-').map(Number);
  var due=new Date(a[0],a[1]-1,a[2]);
  var now=new Date(); var today=new Date(now.getFullYear(),now.getMonth(),now.getDate());
  var diff=Math.round((due-today)/864e5);
  var fmt=due.toLocaleDateString('es',{day:'numeric',month:'short'}).replace('.','');
  if(t.status==='done') return {text:fmt,cls:'done'};
  if(diff<0) return {text:'Vencida · '+fmt,cls:'over'};
  if(diff===0) return {text:'Hoy',cls:'soon'};
  if(diff===1) return {text:'Mañana',cls:'soon'};
  if(diff<=7) return {text:'En '+diff+' días',cls:''};
  return {text:fmt,cls:''};
}
function cardInner(t){
  var d=dueInfo(t), m=byId(members,t.assignee_member_id), ce=canEdit();
  return '<div class="tc-title">'+esc(t.title||'Tarea sin título')+'</div>'+
    '<div class="tc-foot">'+(ce
      ?'<button type="button" class="who" data-who="'+t.id+'" aria-haspopup="menu" title="Cambiar persona asignada">'
      :'<span class="who ro">')+avatar(m)+'<span class="nm">'+(m?esc(mName(m)):'Sin asignar')+'</span>'+(ce?'</button>':'</span>')+
    '<span class="meta">'+(t.notes?'<span class="note-ic" title="Tiene notas">'+NOTE_ICON+'</span>':'')+'<span class="due '+d.cls+'">'+esc(d.text)+'</span></span></div>';
}

/* ---------- Render ---------- */
function render(){
  renderSide(); renderHead(); renderBoard();
  if(teamOpen&&!teamPanel.contains(document.activeElement)) renderTeam();
  if(openId){
    var t=T(openId);
    if(!t){openId=null; drawer.hidden=true;}
    else if(!drawer.contains(document.activeElement)) fillDrawer(t);
  }
}
function renderSide(){
  $('projList').innerHTML=projects.map(function(p,i){
    var list=tasksOf(p.id), d=list.filter(function(t){return t.status==='done';}).length;
    var col=p.color||PCOL[i%PCOL.length];
    return '<button type="button" class="proj glow'+(p.id===activeId?' on':'')+'" data-id="'+p.id+'">'+
      '<span class="pr-row"><i class="pdot" style="background:'+esc(col)+';color:'+esc(col)+'"></i><span class="pr-name">'+esc(p.name)+'</span><span class="pr-n">'+d+'/'+list.length+'</span></span>'+
      '<span class="bar sm"><i style="width:'+(list.length?d/list.length*100:0)+'%"></i></span></button>';
  }).join('');
  $('addProjBtn').hidden=!INFO.is_admin||!$('newProjForm').hidden;
  var p=P();
  $('teamBtn').hidden=!p;
  $('teamCnt').textContent=p?membersOf(p.id).length+(membersOf(p.id).length===1?' persona':' personas'):'';
  var me=members.filter(function(x){return ME&&x.user_id===ME.id;})[0];
  var meta=ME&&ME.user_metadata||{};
  var self={email:(ME&&ME.email||'').toLowerCase(),full_name:meta.full_name||meta.name||(me&&me.full_name)||'',avatar_url:meta.avatar_url||meta.picture||(me&&me.avatar_url)||''};
  $('userAv').innerHTML=avatar(self,true);
  $('userName').textContent=self.full_name||self.email.split('@')[0];
  $('userMail').textContent=self.email;
}
function renderHead(){
  var p=P();
  $('emptyProj').hidden=!!p; $('topBar').hidden=!p; board.hidden=!p;
  if(!p) return;
  var col=p.color||PCOL[0];
  $('pDot').style.background=col; $('pDot').style.color=col;
  if(document.activeElement!==$('pName')) $('pName').value=p.name;
  $('pName').readOnly=!isOwner();
  var r=myRole(p.id);
  $('roleBadge').textContent=ROLE[r]||''; $('roleBadge').className='role-badge r-'+r;
  var list=tasksOf(p.id), d=list.filter(function(t){return t.status==='done';}).length;
  $('progFill').style.width=(list.length?d/list.length*100:0)+'%';
  $('progText').textContent=list.length?(d+' de '+list.length+' hechas'):'Sin tareas';
  $('newTaskBtn').hidden=!canEdit();
  $('delProjBtn').hidden=!isOwner();
}
function renderBoard(){
  var p=P(); if(!p){board.innerHTML='';return;}
  var list=tasksOf(p.id), ce=canEdit();
  board.innerHTML=STATUSES.map(function(s){
    var col=list.filter(function(t){return t.status===s.id;}).sort(function(a,b){return (a.due_date||'9999').localeCompare(b.due_date||'9999');});
    return '<section class="col glow" data-status="'+s.id+'"><header class="col-h"><span class="pill s-'+s.id+'"><i></i>'+s.label+'</span><span class="cnt">'+col.length+'</span></header>'+
      col.map(function(t){return '<article class="tcard glow'+(t.id===openId?' sel':'')+'"'+(ce?' draggable="true"':'')+' tabindex="0" data-id="'+t.id+'">'+cardInner(t)+'</article>';}).join('')+
      (ce?'<button type="button" class="add-col" data-status="'+s.id+'">+ Añadir tarea</button>':'')+'</section>';
  }).join('');
}

/* ---------- Brillo bajo el mouse ---------- */
document.addEventListener('pointermove',function(e){
  var el=e.target.closest&&e.target.closest('.glow');
  while(el){
    var r=el.getBoundingClientRect();
    el.style.setProperty('--mx',(e.clientX-r.left)+'px');
    el.style.setProperty('--my',(e.clientY-r.top)+'px');
    el=el.parentElement&&el.parentElement.closest('.glow');
  }
},{passive:true});

/* ---------- Guardado de tareas ---------- */
function patchTask(id,patch,delay){
  var t=T(id); if(!t) return;
  Object.assign(t,patch);
  pend[id]=Object.assign(pend[id]||{},patch);
  clearTimeout(timers[id]); saving();
  timers[id]=setTimeout(function(){flush(id);},delay||0);
  renderBoard(); renderSide(); renderHead();
}
async function flush(id){
  var patch=pend[id]; clearTimeout(timers[id]);
  if(!patch) return;
  delete pend[id];
  var r=await sb.from('tasks').update(patch).eq('id',id);
  if(r.error){toast('No se pudo guardar: '+friendly(r.error),true); reload();}
  else flash($('dSaved'));
}
function flushAll(){Object.keys(pend).forEach(flush);}
window.addEventListener('pagehide',flushAll);

async function newTask(status){
  var p=P(); if(!p||!canEdit()) return;
  var r=await sb.from('tasks').insert({project_id:p.id,title:'Nueva tarea',status:status||'todo'}).select().single();
  if(r.error){toast('No se pudo crear la tarea: '+friendly(r.error),true); return;}
  tasks.push(r.data); render(); openTask(r.data.id);
  $('dTitle').focus(); $('dTitle').select();
}
$('newTaskBtn').addEventListener('click',function(){newTask('todo');});

/* ---------- Menú de asignación ---------- */
function closeMenu(){menu.hidden=true;menuTask=null;}
function openMenu(btn,taskId){
  var t=T(taskId), p=P(); if(!t||!p||!canEdit()) return;
  menuTask=taskId;
  var html='<button type="button" role="menuitemradio" aria-checked="'+(!t.assignee_member_id)+'" data-id="">'+avatar(null)+'<span>Sin asignar</span></button><hr>';
  html+=membersOf(p.id).map(function(m){return '<button type="button" role="menuitemradio" aria-checked="'+(m.id===t.assignee_member_id)+'" data-id="'+m.id+'">'+avatar(m)+'<span>'+esc(mName(m))+'</span></button>';}).join('');
  if(isOwner()) html+='<hr><button type="button" role="menuitem" data-manage="1"><span>Invitar a alguien…</span></button>';
  menu.innerHTML=html; menu.hidden=false;
  var r=btn.getBoundingClientRect(), mw=menu.offsetWidth, mh=menu.offsetHeight;
  var left=Math.max(8,Math.min(r.left,window.innerWidth-mw-8));
  var top=r.bottom+6; if(top+mh>window.innerHeight-8) top=Math.max(8,r.top-mh-6);
  menu.style.left=left+'px'; menu.style.top=top+'px';
  var cur=menu.querySelector('[aria-checked="true"]'); if(cur) cur.focus();
}
menu.addEventListener('click',function(e){
  var b=e.target.closest('button'); if(!b) return;
  if(b.dataset.manage){closeMenu();openTeam();return;}
  var id=menuTask; closeMenu();
  patchTask(id,{assignee_member_id:b.dataset.id||null});
  if(openId===id) fillDrawer(T(id));
});
document.addEventListener('pointerdown',function(e){
  if(!menu.hidden&&!menu.contains(e.target)&&!e.target.closest('.who')) closeMenu();
});

/* ---------- Tablero ---------- */
board.addEventListener('click',function(e){
  var w=e.target.closest('button.who');
  if(w){
    e.stopPropagation();
    if(!menu.hidden&&menuTask===w.dataset.who) closeMenu(); else openMenu(w,w.dataset.who);
    return;
  }
  var add=e.target.closest('.add-col');
  if(add){newTask(add.dataset.status);return;}
  var c=e.target.closest('.tcard'); if(c) openTask(c.dataset.id);
});
board.addEventListener('keydown',function(e){
  if(e.target.closest('button.who')) return;
  var c=e.target.closest('.tcard');
  if(c&&e.key==='Enter') openTask(c.dataset.id);
});
function clearOver(){board.querySelectorAll('.col.over').forEach(function(c){c.classList.remove('over');});}
board.addEventListener('dragstart',function(e){
  var c=e.target.closest('.tcard'); if(!c) return;
  closeMenu();
  e.dataTransfer.setData('text/plain',c.dataset.id); e.dataTransfer.effectAllowed='move';
  c.classList.add('dragging');
});
board.addEventListener('dragend',function(){clearOver();board.querySelectorAll('.dragging').forEach(function(c){c.classList.remove('dragging');});});
board.addEventListener('dragover',function(e){
  var col=e.target.closest('.col'); if(!col||!canEdit()) return;
  e.preventDefault(); clearOver(); col.classList.add('over');
});
board.addEventListener('drop',function(e){
  var col=e.target.closest('.col'); if(!col||!canEdit()) return;
  e.preventDefault(); clearOver();
  var t=T(e.dataTransfer.getData('text/plain'));
  if(t&&t.status!==col.dataset.status){
    patchTask(t.id,{status:col.dataset.status});
    if(openId===t.id) fillDrawer(t);
  }
});

/* ---------- Panel de tarea ---------- */
$('dStatus').innerHTML=STATUSES.map(function(s){return '<button type="button" class="s-'+s.id+'" data-s="'+s.id+'" aria-pressed="false"><i></i>'+s.label+'</button>';}).join('');
function fillDrawer(t){
  var p=P(), ce=canEdit(); if(!p||!t) return;
  $('dProj').textContent=p.name;
  $('dTitle').value=t.title||''; $('dDue').value=t.due_date||''; $('dNotes').value=t.notes||'';
  $('dWho').innerHTML='<option value="">Sin asignar</option>'+membersOf(p.id).map(function(m){return '<option value="'+m.id+'">'+esc(mName(m))+'</option>';}).join('');
  $('dWho').value=t.assignee_member_id||'';
  $('dStatus').querySelectorAll('button').forEach(function(b){b.setAttribute('aria-pressed',String(b.dataset.s===t.status)); b.disabled=!ce;});
  ['dTitle','dDue','dNotes','dWho'].forEach(function(id){$(id).disabled=!ce;});
  $('dDelete').hidden=!ce; $('dInvite').hidden=!isOwner();
}
function hidePanels(){flushAll(); drawer.hidden=true; teamPanel.hidden=true; openId=null; teamOpen=false;}
function openTask(id){
  var t=T(id); if(!t) return;
  closeMenu(); hidePanels();
  openId=id; drawer.hidden=false; fillDrawer(t); renderBoard();
}
function closeDrawer(){
  if(!openId) return;
  flushAll(); openId=null; drawer.hidden=true; renderBoard();
}
$('dTitle').addEventListener('input',function(){patchTask(openId,{title:$('dTitle').value},500);});
$('dDue').addEventListener('input',function(){patchTask(openId,{due_date:$('dDue').value||null});});
$('dNotes').addEventListener('input',function(){patchTask(openId,{notes:$('dNotes').value},600);});
$('dWho').addEventListener('change',function(){patchTask(openId,{assignee_member_id:$('dWho').value||null});});
$('dStatus').addEventListener('click',function(e){
  var b=e.target.closest('button'); if(!b||b.disabled) return;
  patchTask(openId,{status:b.dataset.s}); fillDrawer(T(openId));
});
$('dInvite').addEventListener('click',openTeam);
$('dClose').addEventListener('click',closeDrawer);

/* ---------- Miembros ---------- */
function openTeam(){
  if(!P()) return;
  closeMenu(); hidePanels();
  teamOpen=true; teamPanel.hidden=false; $('tErr').textContent=''; renderTeam();
}
function closeTeam(){if(!teamOpen) return; teamOpen=false; teamPanel.hidden=true;}
function renderTeam(){
  var p=P(); if(!p) return;
  var own=isOwner();
  $('tHelp').textContent=own?'Tú decides quién entra a este proyecto y qué puede hacer.':'Estas son las personas del proyecto. Solo el propietario puede cambiarlas.';
  $('tForm').hidden=!own;
  var order={owner:0,editor:1,viewer:2};
  $('tList').innerHTML=membersOf(p.id).slice().sort(function(a,b){return order[a.role]-order[b.role]||a.email.localeCompare(b.email);}).map(function(m){
    var role=(own&&m.role!=='owner')
      ?'<select class="input mrole" data-id="'+m.id+'" aria-label="Rol de '+esc(mName(m))+'"><option value="editor"'+(m.role==='editor'?' selected':'')+'>Colaborador</option><option value="viewer"'+(m.role==='viewer'?' selected':'')+'>Lector</option></select>'
      :'<span class="role-badge r-'+m.role+'">'+ROLE[m.role]+'</span>';
    return '<div class="mrow">'+avatar(m,true)+'<span class="minfo"><span class="mname">'+esc(mName(m))+'</span><span class="mmail">'+esc(m.email)+'</span>'+(m.user_id?'':'<span class="mpend">Invitación pendiente</span>')+'</span>'+role+
      (own&&m.role!=='owner'?'<button type="button" class="btn ghost sm m-del" data-id="'+m.id+'">Quitar</button>':'')+'</div>';
  }).join('');
}
$('teamBtn').addEventListener('click',function(){teamOpen?closeTeam():openTeam();});
$('tClose').addEventListener('click',closeTeam);

$('tForm').addEventListener('submit',async function(e){
  e.preventDefault();
  var p=P(); if(!p||!isOwner()) return;
  var email=$('tNew').value.trim().toLowerCase(), err=$('tErr'); err.textContent='';
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)){err.textContent='Escribe un correo válido.';return;}
  var r=await sb.from('project_members').insert({project_id:p.id,email:email,role:$('tRole').value}).select().single();
  if(r.error){err.textContent=friendly(r.error);return;}
  members.push(r.data); $('tNew').value=''; flash($('tSaved')); render(); renderTeam();
});
$('tList').addEventListener('change',async function(e){
  var sel=e.target.closest('.mrole'); if(!sel) return;
  var m=byId(members,sel.dataset.id); if(!m) return;
  var r=await sb.from('project_members').update({role:sel.value}).eq('id',m.id);
  if(r.error){toast('No se pudo cambiar el rol: '+friendly(r.error),true); reload(); return;}
  m.role=sel.value; flash($('tSaved')); render();
});
var armedMember=null, armedTimer=null;
$('tList').addEventListener('click',async function(e){
  var b=e.target.closest('.m-del'); if(!b) return;
  var id=b.dataset.id;
  if(armedMember!==id){
    armedMember=id; b.textContent='¿Seguro?'; b.classList.add('danger');
    clearTimeout(armedTimer); armedTimer=setTimeout(function(){armedMember=null;renderTeam();},3000);
    return;
  }
  armedMember=null; clearTimeout(armedTimer);
  var r=await sb.from('project_members').delete().eq('id',id);
  if(r.error){toast('No se pudo quitar: '+friendly(r.error),true); return;}
  members=members.filter(function(m){return m.id!==id;});
  tasks.forEach(function(t){if(t.assignee_member_id===id) t.assignee_member_id=null;});
  flash($('tSaved')); render(); renderTeam();
});

/* ---------- Eliminar (con doble confirmación en pantalla) ---------- */
function armable(btn,label,armedLabel,action){
  var timer=null;
  btn.addEventListener('click',function(){
    if(btn.dataset.armed){
      clearTimeout(timer); delete btn.dataset.armed; btn.textContent=label; action();
    }else{
      btn.dataset.armed='1'; btn.textContent=armedLabel;
      timer=setTimeout(function(){delete btn.dataset.armed;btn.textContent=label;},3000);
    }
  });
}
armable($('dDelete'),'Eliminar tarea','Confirmar eliminación',async function(){
  var id=openId; if(!id) return;
  var r=await sb.from('tasks').delete().eq('id',id);
  if(r.error){toast('No se pudo eliminar: '+friendly(r.error),true); return;}
  tasks=tasks.filter(function(t){return t.id!==id;}); delete pend[id];
  openId=null; drawer.hidden=true; render();
});
armable($('delProjBtn'),'Eliminar proyecto','Confirmar eliminación',async function(){
  var p=P(); if(!p||!isOwner()) return;
  var r=await sb.from('projects').delete().eq('id',p.id);
  if(r.error){toast('No se pudo eliminar: '+friendly(r.error),true); return;}
  hidePanels(); await reload();
});

/* ---------- Proyectos ---------- */
$('projList').addEventListener('click',function(e){
  var b=e.target.closest('.proj'); if(!b||b.dataset.id===activeId) return;
  activeId=b.dataset.id; lsSet(LS_ACTIVE,activeId); closeMenu(); hidePanels(); render();
});
$('addProjBtn').addEventListener('click',function(){
  $('newProjForm').hidden=false; $('addProjBtn').hidden=true; $('newProjName').value=''; $('newProjName').focus();
});
function closeProjForm(){$('newProjForm').hidden=true; $('addProjBtn').hidden=!INFO.is_admin;}
$('cancelProj').addEventListener('click',closeProjForm);
$('newProjForm').addEventListener('submit',async function(e){
  e.preventDefault();
  if(!INFO.is_admin||!ME) return;
  var name=$('newProjName').value.trim()||'Proyecto nuevo';
  var r=await sb.from('projects').insert({name:name,color:PCOL[projects.length%PCOL.length],owner_id:ME.id}).select().single();
  if(r.error){toast('No se pudo crear el proyecto: '+friendly(r.error),true); return;}
  activeId=r.data.id; lsSet(LS_ACTIVE,activeId); hidePanels(); closeProjForm();
  await reload(); if(!appShown) showApp();
});
$('pName').addEventListener('input',function(){
  var p=P(); if(!p||!isOwner()) return;
  var name=$('pName').value.trim(); if(!name) return;
  p.name=name; renderSide(); if(!drawer.hidden) $('dProj').textContent=name;
  clearTimeout(projTimer);
  projTimer=setTimeout(async function(){
    var r=await sb.from('projects').update({name:name}).eq('id',p.id);
    if(r.error){toast('No se pudo renombrar: '+friendly(r.error),true); reload();}
  },500);
});
$('pName').addEventListener('blur',function(){var p=P(); if(p) $('pName').value=p.name;});

document.addEventListener('keydown',function(e){
  if(e.key!=='Escape') return;
  if(!menu.hidden){closeMenu();return;}
  if(!$('newProjForm').hidden){closeProjForm();return;}
  if(teamOpen){closeTeam();return;}
  closeDrawer();
});

showGate('loading');
})();
