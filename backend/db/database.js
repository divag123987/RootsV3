const path   = require('path');
const fs     = require('fs');
const bcrypt = require('bcryptjs');

// Where to persist data. On Railway, set DATA_DIR to your mounted volume path (e.g. /data)
// so data survives redeploys, restarts, and host migrations. Falls back to this folder locally.
const DATA_DIR = process.env.DATA_DIR && process.env.DATA_DIR.trim() ? process.env.DATA_DIR.trim() : __dirname;
try { if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true }); } catch (e) { console.error('DATA_DIR init error:', e.message); }
const DB_PATH = path.join(DATA_DIR, 'data.json');
console.log('[JobQlick] Data file:', DB_PATH);

let store = {
  users: [], clients: [], jobs: [], candidates: [], leads: [],
  lead_logs: [], candidate_logs: [], client_logs: [], job_logs: [],
  dismissed_notifs: {},
  pitches: [],
  reminders: [],
  _ids: { users:0, clients:0, jobs:0, candidates:0, leads:0, lead_logs:0, candidate_logs:0, client_logs:0, job_logs:0 }
};

function save() { fs.writeFileSync(DB_PATH, JSON.stringify(store, null, 2)); }
function load() {
  if (fs.existsSync(DB_PATH)) {
    try { store = JSON.parse(fs.readFileSync(DB_PATH, 'utf8')); }
    catch(e) { console.error('DB load error:', e.message); }
  }
  if (!store.candidate_logs) store.candidate_logs = [];
  if (!store.client_logs)    store.client_logs    = [];
  if (!store.job_logs)       store.job_logs       = [];
  if (!store.dismissed_notifs) store.dismissed_notifs = {};
  if (!store.pitches) store.pitches = [];
  if (!store.reminders) store.reminders = [];
  if (!store._ids.reminders) store._ids.reminders = 0;
  if (!store._ids.pitches) store._ids.pitches = 0;
  if (!store._ids.candidate_logs) store._ids.candidate_logs = 0;
  if (!store._ids.client_logs)    store._ids.client_logs    = 0;
  if (!store._ids.job_logs)       store._ids.job_logs       = 0;
}
function nextId(t) { store._ids[t] = (store._ids[t]||0)+1; return store._ids[t]; }
// ISO timestamp (UTC) — frontend converts to IST for display
function now() { return new Date().toISOString(); }

const db = {
  // ── USERS ──────────────────────────────────────────────────
  getUsers:        ()      => store.users,
  getUserById:     (id)    => store.users.find(u => u.id===id),
  getUserByEmail:  (email) => store.users.find(u => u.email===email.toLowerCase()),
  createUser(d) {
    const u = { id:nextId('users'), ...d, email:d.email.toLowerCase(), is_active:1, created_at:now(), last_login:null };
    store.users.push(u); save(); return u;
  },
  updateUser(id, d) {
    const i = store.users.findIndex(u=>u.id===id);
    if(i<0) return null;
    store.users[i] = {...store.users[i], ...d};
    save(); return store.users[i];
  },
  touchLogin(id) { const u=store.users.find(u=>u.id===id); if(u){u.last_login=now();save();} },

  // ── CLIENTS ────────────────────────────────────────────────
  getClients:    ()   => store.clients,
  getClientById: (id) => store.clients.find(c=>c.id===id),
  createClient(d) {
    const actor = d._actor || 'System';
    const c = { id:nextId('clients'), ...d, secondary_contacts:d.secondary_contacts||[], docs:d.docs||[], created_at:now(), updated_at:now() };
    delete c._actor;
    store.clients.push(c); save();
    db.createClientLog({ client_id:c.id, type:'created', note:`Client onboarded`, ref_date:c.onboarding_date, ref_user:actor });
    return c;
  },
  updateClient(id, d) {
    const i = store.clients.findIndex(c=>c.id===id);
    if(i<0) return null;
    const actor = d._actor || 'System';
    const prev = store.clients[i];
    const upd = {...prev, ...d, updated_at:now()};
    delete upd._actor;
    store.clients[i] = upd;
    save();
    db.createClientLog({ client_id:id, type:'updated', note:`Client details updated`, ref_user:actor });
    return store.clients[i];
  },
  deleteClient(id) {
    const jids = store.jobs.filter(j=>j.client_id===id).map(j=>j.id);
    store.candidates     = store.candidates.filter(c=>!jids.includes(c.job_id));
    store.candidate_logs = store.candidate_logs.filter(l=>!jids.includes(l.job_id));
    store.jobs        = store.jobs.filter(j=>j.client_id!==id);
    store.client_logs = store.client_logs.filter(l=>l.client_id!==id);
    store.clients     = store.clients.filter(c=>c.id!==id);
    save();
  },

  // ── CLIENT LOGS (account management reminder source) ────────
  getClientLogs: (cid) => store.client_logs.filter(l=>l.client_id===Number(cid)),
  createClientLog(d) {
    const ts = now();
    const l = { id:nextId('client_logs'), ...d, ref_datetime:ts, ref_user:d.ref_user||'System', created_at:ts };
    store.client_logs.push(l); save(); return l;
  },

  // ── JOBS ───────────────────────────────────────────────────
  getJobs:    (cid) => cid ? store.jobs.filter(j=>j.client_id===Number(cid)) : store.jobs,
  getJobById: (id)  => store.jobs.find(j=>j.id===id),
  createJob(d) {
    const actor = d._actor || 'System';
    const j = { id:nextId('jobs'), ...d, status:'open', created_at:now(), updated_at:now() };
    delete j._actor;
    store.jobs.push(j); save();
    // Log on the client: a new job was posted on this date (user-entered job.date is the reference point)
    db.createClientLog({ client_id:j.client_id, type:'job_posted', note:`Job posted: "${j.title}"`, ref_date:j.date, job_id:j.id, ref_user:actor });
    // Log on the job itself
    db.createJobLog({ job_id:j.id, type:'created', note:`Job posted with ${((j.positions||[]).reduce((s,p)=>s+Number(p.count||0),0))} position(s)`, ref_user:actor });
    return j;
  },
  updateJob(id, d) {
    const i = store.jobs.findIndex(j=>j.id===id);
    if(i<0) return null;
    const actor = d._actor || 'System';
    const prev = store.jobs[i];
    const upd = {...prev, ...d, updated_at:now()};
    delete upd._actor;
    store.jobs[i] = upd;
    if (d.status && d.status !== prev.status) {
      db.createJobLog({ job_id:id, type:'status_change', note:`Job marked as "${d.status}"`, ref_user:actor });
    }
    save(); return store.jobs[i];
  },
  deleteJob(id) {
    store.candidates     = store.candidates.filter(c=>c.job_id!==id);
    store.candidate_logs = store.candidate_logs.filter(l=>l.job_id!==id);
    store.client_logs    = store.client_logs.filter(l=>l.job_id!==id);
    store.job_logs        = store.job_logs.filter(l=>l.job_id!==id);
    store.jobs = store.jobs.filter(j=>j.id!==id);
    save();
  },

  // ── JOB LOGS ───────────────────────────────────────────────
  getJobLogs: (jid) => store.job_logs.filter(l=>l.job_id===Number(jid)).sort((a,b)=>new Date(b.created_at)-new Date(a.created_at)),
  createJobLog(d) {
    const ts = now();
    const l = { id:nextId('job_logs'), ...d, ref_datetime:ts, ref_user:d.ref_user||'System', created_at:ts };
    store.job_logs.push(l); save(); return l;
  },

  // ── CANDIDATES ─────────────────────────────────────────────
  getCandidates:    (jid) => jid ? store.candidates.filter(c=>c.job_id===Number(jid)) : store.candidates,
  getCandidateById: (id)  => store.candidates.find(c=>c.id===id),
  createCandidate(d) {
    const actor = d._actor || d.recruiter_name || 'System';
    const c = {
      id:nextId('candidates'), ...d,
      status: d.status || 'CV Submitted',
      created_at: now(), updated_at: now()
    };
    delete c._actor;
    store.candidates.push(c); save();
    // Activity log entry with SYSTEM date (when actually added) — this is the reminder clock start
    db.createCandidateLog({
      candidate_id:c.id, job_id:c.job_id, type:'added',
      note:`Candidate added with status "${c.status}"`,
      status:c.status, system_date:now(),
      recruiter_id:c.recruiter_id, recruiter_name:c.recruiter_name, ref_user:actor
    });
    return c;
  },
  updateCandidate(id, d) {
    const i = store.candidates.findIndex(c=>c.id===id);
    if(i<0) return null;
    const actor = d._actor || d.recruiter_name || null;
    const prev = store.candidates[i];
    const update = { ...prev, ...d, updated_at: now() };
    delete update._actor;
    if (d.status && d.status !== prev.status) {
      update.status_changed_at = now();
      db.createCandidateLog({
        candidate_id:id, job_id:prev.job_id, type:'status_change',
        note:`Status changed from "${prev.status}" to "${d.status}"`,
        from_status:prev.status, status:d.status, system_date:now(),
        recruiter_id:prev.recruiter_id, recruiter_name:prev.recruiter_name,
        ref_user:actor||prev.recruiter_name||'System'
      });
    }
    store.candidates[i] = update;
    save(); return store.candidates[i];
  },
  deleteCandidate(id) {
    store.candidate_logs = store.candidate_logs.filter(l=>l.candidate_id!==id);
    store.candidates = store.candidates.filter(c=>c.id!==id);
    save();
  },

  // ── CANDIDATE LOGS (internal — drives reminder engine, not shown raw to user) ──
  getCandidateLogs: (cid) => store.candidate_logs.filter(l=>l.candidate_id===Number(cid)).sort((a,b)=>new Date(b.system_date)-new Date(a.system_date)),
  getAllCandidateLogs: () => store.candidate_logs,
  createCandidateLog(d) {
    const ts = now();
    const l = { id:nextId('candidate_logs'), ...d, ref_datetime:ts, ref_user:d.ref_user||d.recruiter_name||'System', created_at:ts };
    store.candidate_logs.push(l); save(); return l;
  },

  // ── LEADS ──────────────────────────────────────────────────
  getLeads:    ()   => store.leads,
  // ── SALES PITCHES (pitch library with notes + reminders) ──
  getPitches: () => store.pitches || [],
  // ── REMINDERS ──
  getReminders: (uid) => (store.reminders||[]).filter(r=>!uid || r.user_id===uid || r.user_id==null),
  createReminder(d){
    if(!store.reminders) store.reminders=[];
    if(!store._ids.reminders) store._ids.reminders=0;
    const r = { id: nextId('reminders'), entity_type:'', entity_id:null, entity_name:'',
      date:null, note:'', done:false, user_id:null, created_at:now(), ...d };
    store.reminders.push(r); save(); return r;
  },
  updateReminder(id,d){
    if(!store.reminders) return null;
    const i=store.reminders.findIndex(r=>r.id===Number(id));
    if(i<0) return null;
    store.reminders[i]={...store.reminders[i],...d}; save(); return store.reminders[i];
  },
  deleteReminder(id){
    if(!store.reminders) return;
    store.reminders=store.reminders.filter(r=>r.id!==Number(id)); save();
  },
  getPitchById: (id) => (store.pitches||[]).find(p=>p.id===Number(id)),
  createPitch(d){
    if(!store.pitches) store.pitches=[];
    if(!store._ids.pitches) store._ids.pitches=0;
    const p = { id: nextId('pitches'), title:'', industry:'', body:'', notes:'',
      reminder_date:null, reminder_note:'', tags:[], created_at:now(), updated_at:now(), ...d };
    store.pitches.push(p); save(); return p;
  },
  updatePitch(id,d){
    if(!store.pitches) store.pitches=[];
    const i = store.pitches.findIndex(p=>p.id===Number(id));
    if(i<0) return null;
    store.pitches[i] = { ...store.pitches[i], ...d, updated_at:now() };
    save(); return store.pitches[i];
  },
  deletePitch(id){
    if(!store.pitches) return;
    store.pitches = store.pitches.filter(p=>p.id!==Number(id)); save();
  },
  getLeadById: (id) => store.leads.find(l=>l.id===id),
  createLead(d) {
    const l = { id:nextId('leads'), ...d, status:d.status||'No Call', created_at:now(), updated_at:now() };
    store.leads.push(l); save();
    db.createLeadLog({ lead_id:l.id, note:`Lead created with status "${l.status}"`,
      created_by:d.created_by||null, created_by_name:d.created_by_name||'System',
      is_status_change:true, log_type:'created', system_date:now(), status:l.status });
    return l;
  },
  updateLead(id, d) {
    const i = store.leads.findIndex(l=>l.id===id);
    if(i<0) return null;
    const prev = store.leads[i];
    const update = { ...prev, ...d, updated_at:now() };
    const changedByName = d._changed_by_name || 'System';
    const changedBy = d._changed_by || null;
    delete update._changed_by; delete update._changed_by_name;
    if (d.status && d.status !== prev.status) {
      db.createLeadLog({
        lead_id:id, note:`Status changed from "${prev.status}" to "${d.status}"`,
        created_by:changedBy, created_by_name:changedByName,
        is_status_change:true, system_date:now(), status:d.status
      });
    }
    store.leads[i] = update;
    save(); return store.leads[i];
  },
  deleteLead(id) {
    store.lead_logs = store.lead_logs.filter(l=>l.lead_id!==id);
    store.leads = store.leads.filter(l=>l.id!==id);
    save();
  },

  // ── LEAD LOGS ──────────────────────────────────────────────
  getLeadLogs:    (lid) => store.lead_logs.filter(l=>l.lead_id===Number(lid)),
  getDismissedNotifs: (uid) => store.dismissed_notifs[String(uid)] || [],
  dismissNotif: (uid, key) => {
    const k = String(uid);
    if (!store.dismissed_notifs[k]) store.dismissed_notifs[k] = [];
    if (!store.dismissed_notifs[k].includes(key)) { store.dismissed_notifs[k].push(key); save(); }
  },
  createLeadLog(d) {
    const ts = now();
    const l = { id:nextId('lead_logs'), system_date:ts, ...d, ref_datetime:ts, ref_user:d.created_by_name||d.ref_user||'System', created_at:ts };
    store.lead_logs.push(l); save(); return l;
  },
  deleteLeadLog(id) { store.lead_logs=store.lead_logs.filter(l=>l.id!==id); save(); }
};

function initDb() {
  const dir = path.dirname(DB_PATH);
  if(!fs.existsSync(dir)) fs.mkdirSync(dir,{recursive:true});
  load();
  if(store.users.length===0) {
    const hash = bcrypt.hashSync('DShree@123',10);
    db.createUser({ email:'divyansh@jobqlick.com', username:'divyansh', full_name:'Divyansh', password:hash, role:'super_admin' });
    console.log('Super admin → divyansh@jobqlick.com / DShree@123');
  }
  console.log(`DB ready — ${store.users.length} users, ${store.clients.length} clients, ${store.candidates.length} candidates, ${store.leads.length} leads`);
}

module.exports = { db, initDb };
