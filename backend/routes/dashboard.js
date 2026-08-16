const express = require('express');
const { db }  = require('../db/database');
const { requireAuth } = require('../middleware/auth');
const router  = express.Router();
router.use(requireAuth);

function daysBetween(a, b) {
  return Math.floor((new Date(b) - new Date(a)) / 86400000);
}
function nowISO() { return new Date().toISOString(); }

// Statuses that stop candidate reminders
const PIPE_STATUSES = ['CV Submitted','HR Feedback Pending','In Interview Process','Offer Accepted','Rejected','On Hold'];

// ── RECRUITMENT DASHBOARD ──────────────────────────────────────
router.get('/recruitment', (req, res) => {
  const today   = nowISO();
  const jobs    = db.getJobs();
  const clients = db.getClients();
  const allCands = db.getCandidates();
  const reminders = [];

  jobs.filter(j => j.status === 'open').forEach(job => {
    const client   = clients.find(c => c.id === job.client_id);
    const jobCands = allCands.filter(c => c.job_id === job.id);
    const jobAge   = daysBetween(job.date, today);

    // Only essential reminder: open job with NO CVs after 3 days
    if (jobCands.length === 0 && jobAge >= 3) {
      reminders.push({ type:'no-cv', days:jobAge, escalated:jobAge>=7,
        job_id:job.id, job_title:job.title, client_id:job.client_id, client_name:client?.name });
    }
  });

  // Client account management: no active job from system date in 45 days
  const clientFlags = clients.map(client => {
    const cjobs  = jobs.filter(j => j.client_id === client.id);
    const latest = cjobs.sort((a,b) => new Date(b.created_at)-new Date(a.created_at))[0]; // system date
    const daysSince = latest ? daysBetween(latest.created_at, today) : null;
    return {
      id:client.id, name:client.name, company_type:client.company_type, poc_name:client.poc_name||'—',
      latest_job_date:latest?.date||null, days_since_job:daysSince, stale:daysSince!==null&&daysSince>=45
    };
  });

  // Filters
  const { client_id, job_id, recruiter_id } = req.query;
  let filteredCands = allCands;
  if (client_id) { const ids=jobs.filter(j=>j.client_id===Number(client_id)).map(j=>j.id); filteredCands=filteredCands.filter(c=>ids.includes(c.job_id)); }
  if (job_id)       filteredCands = filteredCands.filter(c=>c.job_id===Number(job_id));
  if (recruiter_id) filteredCands = filteredCands.filter(c=>c.recruiter_id===Number(recruiter_id));

  const pipeline = PIPE_STATUSES.map(s => ({ status:s, count:filteredCands.filter(c=>c.status===s).length }));

  // Recruiters: include senior_recruiter too
  const recruiters = db.getUsers().filter(u=>['junior_recruiter','senior_recruiter'].includes(u.role)&&u.is_active);
  const days = [];
  for (let i=29;i>=0;i--){ const d=new Date(); d.setDate(d.getDate()-i); days.push(d.toISOString().split('T')[0]); }

  const recruiterDaily = recruiters.map(r => {
    const rCands = allCands.filter(c=>c.recruiter_id===r.id);
    return { id:r.id, name:r.full_name, data:days.map(ds=>rCands.filter(c=>c.date===ds).length) };
  });
  const dayLabels = days.map(ds=>new Date(ds).toLocaleDateString('en-IN',{month:'short',day:'numeric'}));

  const clientSnapshot = clients.map(client => {
    const cjobs = jobs.filter(j=>j.client_id===client.id);
    const cids  = cjobs.map(j=>j.id);
    const cands = allCands.filter(c=>cids.includes(c.job_id));
    return {
      id:client.id, name:client.name, company_type:client.company_type, poc_name:client.poc_name||'—',
      job_count:cjobs.length, open_jobs:cjobs.filter(j=>j.status==='open').length,
      cv_count:cands.length,
      cv_submitted: cands.filter(c=>c.status==='CV Submitted').length,
      interview:  cands.filter(c=>c.status==='Interview').length,
      offer:      cands.filter(c=>c.status==='Offer Accepted').length,
      on_hold:    cands.filter(c=>c.status==='On Hold').length,
      rejected:   cands.filter(c=>c.status==='Rejected').length
    };
  });

  const filterData = {
    companies: clients.map(c=>({id:c.id,name:c.name})),
    jobs: jobs.map(j=>({id:j.id,title:j.title,client_id:j.client_id})),
    recruiters: recruiters.map(r=>({id:r.id,name:r.full_name}))
  };

  res.json({
    stats:{
      clients:clients.length, open_jobs:jobs.filter(j=>j.status==='open').length,
      closed_jobs:jobs.filter(j=>j.status==='closed').length,
      total_jobs:jobs.length, candidates:allCands.length, reminders:reminders.length
    },
    reminders, dayLabels, recruiterDaily, pipeline, clientSnapshot, clientFlags, filterData
  });
});

// ── RECRUITER PERFORMANCE ──────────────────────────────────────
router.get('/recruiter-performance', (req, res) => {
  const allCands  = db.getCandidates();
  const recruiters = db.getUsers().filter(u=>['junior_recruiter','senior_recruiter'].includes(u.role)&&u.is_active);
  const today = nowISO();
  const days = [];
  for (let i=29;i>=0;i--){ const d=new Date(); d.setDate(d.getDate()-i); days.push(d.toISOString().split('T')[0]); }

  const recruiterStats = recruiters.map(r => {
    const rCands   = allCands.filter(c=>c.recruiter_id===r.id);
    const offered  = rCands.filter(c=>c.status==='Offer Accepted').length;
    const rejected = rCands.filter(c=>c.status==='Rejected').length;
    const onHold   = rCands.filter(c=>c.status==='On Hold').length;
    return {
      id:r.id, name:r.full_name, email:r.email, role:r.role,
      total: rCands.length,
      cv_submitted: rCands.filter(c=>c.status==='CV Submitted').length,
      interview:    rCands.filter(c=>c.status==='Interview').length,
      offer_accepted: offered, on_hold: onHold, rejected,
      conversion_rate: rCands.length ? Math.round(offered/rCands.length*100) : 0,
      reject_rate: rCands.length ? Math.round(rejected/rCands.length*100) : 0,
      last7: days.slice(-7).map(ds => ({
        date:ds, label:new Date(ds).toLocaleDateString('en-IN',{weekday:'short'}),
        count:rCands.filter(c=>c.date===ds).length
      })),
      last30: days.map(ds=>rCands.filter(c=>c.date===ds).length)
    };
  }).sort((a,b)=>b.total-a.total);

  res.json({ dayLabels:days.map(ds=>new Date(ds).toLocaleDateString('en-IN',{month:'short',day:'numeric'})), recruiterStats });
});

// ── LEADS DASHBOARD ────────────────────────────────────────────
router.get('/leads', (req, res) => {
  let allLeads = db.getLeads();
  const CONVERTED = 'Converted & First Job';
  const LOST = 'Rejected / Lost';
  const MEETING = 'Meeting Completed / Proposal Sent';

  // Build the lead-generator filter list (only for roles that can see everyone's data)
  const leadGenList = [];
  if (req.session.role !== 'junior_lead_generator') {
    const seenLg = new Set();
    db.getLeads().forEach(l => {
      if (l.lead_gen_id && !seenLg.has(l.lead_gen_id)) { seenLg.add(l.lead_gen_id); leadGenList.push({ id:l.lead_gen_id, name:l.lead_gen_name||`User ${l.lead_gen_id}` }); }
    });
    leadGenList.sort((a,b)=>a.name.localeCompare(b.name));
  }

  // Junior lead generators only see analytics for leads assigned to them
  if (req.session.role === 'junior_lead_generator') {
    const uid = req.session.userId;
    allLeads = allLeads.filter(l => l.lead_gen_id === uid || l.sales_poc_id === uid);
  }

  // Optional filter by a specific lead generator (matches lead_gen_id)
  const lgFilter = req.query.lead_gen ? Number(req.query.lead_gen) : null;
  if (lgFilter) allLeads = allLeads.filter(l => l.lead_gen_id === lgFilter);

  // Date range (defaults to last 30 days)
  const { from, to } = req.query;
  const today = new Date();
  const defFrom = new Date(); defFrom.setDate(defFrom.getDate()-29);
  const rangeFrom = from ? new Date(from) : defFrom;
  const rangeTo   = to   ? new Date(to)   : today;
  rangeFrom.setHours(0,0,0,0); rangeTo.setHours(23,59,59,999);

  // Use the user-entered lead date (falls back to created_at if a lead has no date).
  // This makes back-dated leads appear on the date the user chose, not when they were entered.
  const leadDay = (l) => {
    const raw = l.date || l.created_at || '';
    return String(raw).split('T')[0]; // YYYY-MM-DD
  };
  const inRange = (l) => {
    const d = new Date(leadDay(l)); d.setHours(12,0,0,0);
    return d >= rangeFrom && d <= rangeTo;
  };

  // Filter leads to those whose date falls within the selected range — the whole dashboard reflects the range
  const leads = allLeads.filter(inRange);

  // Build daily series across the selected range, counting by the user-entered date
  const daily = [];
  const cursor = new Date(rangeFrom);
  let guard = 0;
  while (cursor <= rangeTo && guard < 400) {
    const ds = cursor.toISOString().split('T')[0];
    daily.push({ date:ds, label:cursor.toLocaleDateString('en-IN',{month:'short',day:'numeric'}),
      added: leads.filter(l=>leadDay(l)===ds).length });
    cursor.setDate(cursor.getDate()+1); guard++;
  }

  const total     = leads.length;
  const converted = leads.filter(l=>l.status===CONVERTED).length;
  const meeting   = leads.filter(l=>l.status===MEETING).length;
  const lost      = leads.filter(l=>l.status===LOST).length;
  const future    = leads.filter(l=>l.status==='Future Closure').length;
  const inConv    = leads.filter(l=>l.status==='In Conversation').length;
  const noCall    = leads.filter(l=>l.status==='No Call').length;

  const conversionRate = total ? Math.round(converted/total*100) : 0;
  const meetingRate    = total ? Math.round(meeting/total*100) : 0;
  const rejectRate     = total ? Math.round(lost/total*100) : 0;

  const industries = [...new Set(allLeads.map(l=>l.industry).filter(Boolean))];

  res.json({
    stats:{
      total, converted, meeting, lost, future, in_conversation:inConv, no_call:noCall,
      in_pipeline: leads.filter(l=>![CONVERTED,LOST].includes(l.status)).length,
      conversion_rate: conversionRate,
      meeting_rate: meetingRate,
      reject_rate: rejectRate
    },
    breakdown: [
      { status:'No Call', count:noCall },
      { status:'In Conversation', count:inConv },
      { status:MEETING, count:meeting },
      { status:CONVERTED, count:converted },
      { status:'Future Closure', count:future },
      { status:LOST, count:lost }
    ],
    daily, industries,
    lead_gens: leadGenList,
    selected_lead_gen: lgFilter,
    range: { from: rangeFrom.toISOString().split('T')[0], to: rangeTo.toISOString().split('T')[0] }
  });
});

// ── GLOBAL NOTIFICATIONS ───────────────────────────────────────
router.get('/notifications', (req, res) => {
  const today    = nowISO();
  const userId   = req.session.userId;
  const userRole = req.session.role;
  const jobs     = db.getJobs();
  const clients  = db.getClients();
  const allCands = db.getCandidates();
  const leads    = db.getLeads();
  const notifications = [];
  const isManager = ['super_admin','admin','head_operations_manager','head_account_manager','senior_recruiter'].includes(userRole);
  const dismissed = new Set(db.getDismissedNotifs(userId));

  // a) Job assignment notification (personal — only to the assigned recruiter)
  jobs.filter(j=>j.status==='open').forEach(job => {
    if ((job.assigned_to||[]).includes(userId)) {
      notifications.push({ key:`job-assigned-${job.id}`, section:'jobs', type:'assigned', label:`Assigned to you: ${job.title}`,
        sub:clients.find(c=>c.id===job.client_id)?.name||'', days:0, job_id:job.id, client_id:job.client_id, escalated:false, personal:true });
    }
  });

  // a) Lead assignment notification (to the assigned Lead Gen and Sales POC)
  leads.forEach(lead => {
    if (lead.lead_gen_id===userId) {
      notifications.push({ key:`lead-assigned-lg-${lead.id}`, section:'leads', type:'lead-assigned', label:`Lead assigned to you: ${lead.company_name}`,
        sub:`As Lead Generator · ${lead.contact_name||''}`, days:0, lead_id:lead.id, escalated:false, personal:true });
    }
    if (lead.sales_poc_id===userId) {
      notifications.push({ key:`lead-assigned-sp-${lead.id}`, section:'leads', type:'lead-assigned', label:`Lead assigned to you: ${lead.company_name}`,
        sub:`As Sales POC · ${lead.contact_name||''}`, days:0, lead_id:lead.id, escalated:false, personal:true });
    }
  });

  // b) No-CV reminder: open job with NO CVs after 3 days
  jobs.filter(j=>j.status==='open').forEach(job => {
    const assignedTo = job.assigned_to||[];
    if (!isManager && !assignedTo.includes(userId)) return;
    const client   = clients.find(c=>c.id===job.client_id);
    const jobCands = allCands.filter(c=>c.job_id===job.id);
    const jobAge   = daysBetween(job.date, today);
    if (jobCands.length===0 && jobAge>=3) {
      notifications.push({ key:`no-cv-${job.id}`, section:'jobs', type:'no-cv', label:`No CVs — ${job.title}`, sub:client?.name, days:jobAge, job_id:job.id, client_id:job.client_id, escalated:jobAge>=7 });
    }
  });

  // c) Manual reminder added on a lead — fire when its date has arrived
  leads.forEach(lead => {
    const logs = db.getLeadLogs(lead.id);
    logs.forEach(log => {
      if (log.log_type==='reminder' && log.reminder_date && !log.reminder_done) {
        const rd = new Date(log.reminder_date); rd.setHours(0,0,0,0);
        const t  = new Date(today); t.setHours(0,0,0,0);
        if (rd <= t && (log.created_by===userId || lead.lead_gen_id===userId || lead.sales_poc_id===userId || isManager)) {
          const overdue = daysBetween(log.reminder_date, today);
          notifications.push({ key:`lead-reminder-${log.id}`, section:'leads', type:'lead-reminder', label:`Reminder: ${lead.company_name}`,
            sub:log.note||'Scheduled follow-up', days:Math.max(0,overdue), lead_id:lead.id, escalated:overdue>=2 });
        }
      }
    });
  });

  // Filter out anything this user has dismissed
  const visible = notifications.filter(n => !dismissed.has(n.key));
  visible.sort((a,b)=>(b.escalated?1:0)-(a.escalated?1:0)||b.days-a.days);
  res.json({ total:visible.length, jobs:visible.filter(n=>n.section==='jobs'), clients:visible.filter(n=>n.section==='clients'), leads:visible.filter(n=>n.section==='leads'), all:visible });
});

// Dismiss a notification (per-user)

// ── ALERTS ─────────────────────────────────────────────────────
// Rules:
//   leads     — no contact-method change for 4+ days; clears on update or "Converted & First Job"
//   operations— candidate stage unchanged for 4+ days
//   accounts  — no new job from the client in 30+ days
router.get('/alerts', (req, res) => {
  const role = req.session.role;
  const uid  = req.session.userId;
  const nowMs = Date.now();
  const daysAgo = (iso) => iso ? Math.floor((nowMs - new Date(iso).getTime())/86400000) : null;

  // ---- LEAD ALERTS ----
  let leads = db.getLeads();
  if (role === 'junior_lead_generator') leads = leads.filter(l => l.lead_gen_id===uid || l.sales_poc_id===uid);
  const leadAlerts = [];
  leads.forEach(l => {
    if (l.status === 'Converted & First Job') return;      // rule: cleared once first job received
    const ref = l.method_date || l.status_date || l.date || l.created_at;
    const d = daysAgo(ref);
    if (d !== null && d >= 4) {
      leadAlerts.push({
        id: l.id, type:'lead', title: l.company_name,
        sub: `${l.contact_name||''}${l.method?` · last method: ${l.method}`:' · no method recorded yet'}`,
        days: d, severity: d>=10?'high':d>=7?'medium':'low',
        owner: l.lead_gen_name || l.sales_poc_name || 'Unassigned'
      });
    }
  });

  // ---- OPERATION (candidate stage) ALERTS ----
  const jobs = db.getJobs();
  const clients = db.getClients();
  let cands = db.getCandidates();
  if (role === 'junior_recruiter') {
    const myJobIds = new Set(jobs.filter(j=>(j.assigned_to||[]).includes(uid)).map(j=>j.id));
    cands = cands.filter(c => myJobIds.has(c.job_id));
  }
  const FINAL = ['Offer Accepted','Rejected','Duplicate'];
  const opAlerts = [];
  cands.forEach(c => {
    if (FINAL.includes(c.status)) return;                  // settled — no nudge needed
    const job = jobs.find(j=>j.id===c.job_id);
    if (job && job.status === 'closed') return;
    const ref = c.status_changed_at || c.updated_at || c.date || c.created_at;
    const d = daysAgo(ref);
    if (d !== null && d >= 4) {
      opAlerts.push({
        id: c.id, type:'candidate', title: c.name,
        sub: `${job?job.title:'—'} · stage: ${c.status}`,
        days: d, severity: d>=10?'high':d>=7?'medium':'low',
        owner: c.recruiter_name||'Unassigned',
        job_id: c.job_id, client_id: job?job.client_id:null
      });
    }
  });

  // ---- JOB ALERTS: no CV in 4 days ----
  let visJobs = jobs.filter(j=>j.status==='open');
  if (role === 'junior_recruiter') visJobs = visJobs.filter(j=>(j.assigned_to||[]).includes(uid));
  if (role === 'account_manager') { const mine=new Set(clients.filter(c=>c.poc_id===uid).map(c=>c.id));
    visJobs = visJobs.filter(j=>mine.has(j.client_id)); }
  visJobs.forEach(j => {
    const jc = db.getCandidates().filter(c=>c.job_id===j.id);
    const lastCv = jc.length ? jc.map(c=>new Date(c.created_at||c.date).getTime()).sort((a,b)=>b-a)[0] : null;
    const ref = lastCv ? new Date(lastCv).toISOString() : (j.created_at||j.date);
    const d = daysAgo(ref);
    if (d !== null && d >= 4) {
      opAlerts.push({ id:j.id, type:'job', title:j.title,
        sub: jc.length ? `No new CV for ${d} days` : `No CVs at all — open ${d} days`,
        days:d, severity:d>=10?'high':d>=7?'medium':'low',
        owner:(j.assigned_to_names||[]).join(', ')||'Unassigned',
        job_id:j.id, client_id:j.client_id });
    }
  });

  // ---- PROFILE COMPLETENESS ALERTS (≤85%) ----
  const pctOf = (rec, fields) => { let f=0; fields.forEach(k=>{ const v=rec[k];
      if(Array.isArray(v)){ if(v.length) f++; } else if(v && typeof v==='object'){ if(Object.keys(v).length) f++; }
      else if(v!==null&&v!==undefined&&String(v).trim()!=='') f++; });
    return Math.round(f/fields.length*100); };
  const JOB_F=['title','client_id','date','salary','positions','assigned_to_names','jd_file','prescreen_file'];
  const CAND_F=['name','recruiter_name','date','contact','phone','linkedin','designation','org','experience','location','notice','ctc_fixed','expected_ctc','resume','brief'];
  visJobs.forEach(j=>{ const p=pctOf(j,JOB_F);
    if(p<=85) opAlerts.push({ id:j.id, type:'job-incomplete', title:j.title,
      sub:`Job profile only ${p}% complete`, days:0, severity:p<50?'high':p<70?'medium':'low',
      owner:(j.assigned_to_names||[]).join(', ')||'Unassigned', job_id:j.id, client_id:j.client_id }); });
  cands.forEach(c=>{ if(FINAL.includes(c.status)) return; const p=pctOf(c,CAND_F);
    if(p<=85){ const jb=jobs.find(x=>x.id===c.job_id);
      opAlerts.push({ id:c.id, type:'candidate-incomplete', title:c.name,
        sub:`Candidate profile only ${p}% complete`, days:0, severity:p<50?'high':p<70?'medium':'low',
        owner:c.recruiter_name||'Unassigned', job_id:c.job_id, client_id:jb?jb.client_id:null }); } });

  // ---- ACCOUNT ALERTS ----
  const accAlerts = [];
  const visClients = (role==='account_manager') ? clients.filter(c=>c.poc_id===uid) : clients;
  visClients.forEach(cl => {
    const cjobs = jobs.filter(j=>j.client_id===cl.id)
      .sort((a,b)=>new Date(b.created_at||b.date)-new Date(a.created_at||a.date));
    const latest = cjobs[0];
    const ref = latest ? (latest.created_at||latest.date) : (cl.onboarding_date||cl.created_at);
    const d = daysAgo(ref);
    if (d !== null && d >= 30) {
      accAlerts.push({
        id: cl.id, type:'client', title: cl.name,
        sub: latest ? `Last job "${latest.title}" · ${d} days ago` : `No jobs since onboarding`,
        days: d, severity: d>=60?'high':d>=45?'medium':'low',
        owner: cl.poc_name||'Unassigned'
      });
    }
  });

  // Account profile completeness alerts (≤85%)
  const CL_F=['name','onboarding_date','employees','linkedin_url','company_type','industry','poc_name','primary_contact_name','primary_contact_phone','primary_contact_email','commercials','docs'];
  visClients.forEach(cl=>{ const p=pctOf(cl,CL_F);
    if(p<=85) accAlerts.push({ id:cl.id, type:'client-incomplete', title:cl.name,
      sub:`Account profile only ${p}% complete`, days:0,
      severity:p<50?'high':p<70?'medium':'low', owner:cl.poc_name||'Unassigned' }); });

  const sortFn = (a,b)=>b.days-a.days;
  res.json({
    leads: leadAlerts.sort(sortFn),
    operations: opAlerts.sort(sortFn),
    accounts: accAlerts.sort(sortFn),
    counts: { leads:leadAlerts.length, operations:opAlerts.length, accounts:accAlerts.length }
  });
});

// ── REMINDERS (generic, attached to lead/job/client/candidate) ──
router.get('/reminders', (req, res) => {
  res.json(db.getReminders(req.session.userId));
});
router.post('/reminders', (req, res) => {
  const { entity_type, entity_id, entity_name, date, note } = req.body;
  if(!entity_type || !entity_id || !date) return res.status(400).json({error:'entity_type, entity_id and date are required'});
  res.status(201).json(db.createReminder({ entity_type, entity_id:Number(entity_id), entity_name:entity_name||'',
    date, note:note||'', user_id:req.session.userId, created_by_name:req.session.fullName }));
});
router.put('/reminders/:id', (req, res) => {
  const r = db.updateReminder(Number(req.params.id), req.body);
  if(!r) return res.status(404).json({error:'Reminder not found'});
  res.json(r);
});
router.delete('/reminders/:id', (req, res) => { db.deleteReminder(Number(req.params.id)); res.json({success:true}); });

router.post('/notifications/dismiss', (req, res) => {
  const { key } = req.body;
  if (!key) return res.status(400).json({error:'key required'});
  db.dismissNotif(req.session.userId, key);
  res.json({ success:true });
});

// ── JOB MANAGEMENT OVERVIEW ────────────────────────────────────
router.get('/jobs-overview', (req, res) => {
  const today    = nowISO();
  const userId   = req.session.userId;
  const userRole = req.session.role;
  let jobs       = db.getJobs();
  if (req.session.role==='account_manager') {
    const mineIds = new Set(db.getClients().filter(c=>c.poc_id===req.session.userId).map(c=>c.id));
    jobs = jobs.filter(j=>mineIds.has(j.client_id));
  }
  const clients  = db.getClients();
  const allCands = db.getCandidates();

  // Recruiters see only jobs assigned to them; everyone else sees all
  if (userRole === 'junior_recruiter') {
    jobs = jobs.filter(j => (j.assigned_to||[]).includes(userId));
  }

  const ACTIVE = ['CV Submitted','Interview']; // "in process"
  const jobsWithMetrics = jobs.map(job => {
    const client = clients.find(c=>c.id===job.client_id);
    const cands  = allCands.filter(c=>c.job_id===job.id);
    const pipeMap = {};
    PIPE_STATUSES.forEach(s => pipeMap[s] = cands.filter(c=>c.status===s).length);
    const jobAge = daysBetween(job.date, today);
    const closedLocs = job.closed_locations||[];
    // Only OPEN locations count toward positions and target CVs; closed locations contribute 0
    const openPositions = (job.positions||[]).filter(p=>!closedLocs.includes(p.location));
    const positionsTotal      = (job.positions||[]).reduce((s,p)=>s+Number(p.count||0),0);
    const openPositionsTotal  = openPositions.reduce((s,p)=>s+Number(p.count||0),0);
    const cvsInProcess = cands.filter(c=>ACTIVE.includes(c.status)).length;
    const targetCvs = openPositionsTotal * 4; // 4 CVs per OPEN position
    const cvHealth = cvsInProcess >= targetCvs ? 'Good' : 'Low';
    // Strip heavy base64 file blobs from list payloads — keep only a light marker.
    const { jd_file, prescreen_file, ...jobLite } = job;
    return { ...jobLite,
      jd_file: jd_file ? { name: jd_file.name } : null,
      prescreen_file: prescreen_file ? { name: prescreen_file.name } : null,
      client_name:client?.name||'Unknown', client_type:client?.company_type||'',
      total_candidates:cands.length, pipeline:pipeMap, assigned_to:job.assigned_to||[],
      assigned_to_names:job.assigned_to_names||[], job_age:jobAge,
      positions_total:positionsTotal, open_positions_total:openPositionsTotal,
      cvs_in_process:cvsInProcess, target_cvs:targetCvs, cv_health:cvHealth };
  });

  const visibleCands = allCands.filter(c => jobs.some(j=>j.id===c.job_id));
  const stats = {
    total:jobs.length, open:jobs.filter(j=>j.status==='open').length,
    closed:jobs.filter(j=>j.status==='closed').length,
    total_candidates:visibleCands.length,
    cv_submitted:visibleCands.filter(c=>c.status==='CV Submitted').length,
    interview:visibleCands.filter(c=>c.status==='Interview').length,
    offer:visibleCands.filter(c=>c.status==='Offer Accepted').length,
    on_hold:visibleCands.filter(c=>c.status==='On Hold').length,
    rejected:visibleCands.filter(c=>c.status==='Rejected').length,
    jobs_with_no_cv:jobs.filter(j=>j.status==='open'&&allCands.filter(c=>c.job_id===j.id).length===0).length
  };

  res.json({ jobs:jobsWithMetrics, stats });
});

// ── CLIENT DASHBOARD ───────────────────────────────────────────
router.get('/clients-overview', (req, res) => {
  const today   = nowISO();
  const _allCl  = db.getClients();
  // Account managers only see analytics for accounts assigned to them
  const clients = (req.session.role==='account_manager') ? _allCl.filter(c=>c.poc_id===req.session.userId) : _allCl;
  const jobs    = db.getJobs();
  const cands   = db.getCandidates();

  const clientsWithMetrics = clients.map(client => {
    const cjobs  = jobs.filter(j=>j.client_id===client.id);
    const cids   = cjobs.map(j=>j.id);
    const ccands = cands.filter(c=>cids.includes(c.job_id));
    // Use system date (created_at) for staleness
    const sortedBySystem = cjobs.sort((a,b)=>new Date(b.created_at)-new Date(a.created_at));
    const latest    = sortedBySystem[0];
    const daysSince = latest ? daysBetween(latest.created_at, today) : null;

    // Per-job analytics
    const jobAnalytics = cjobs.map(job => {
      const jCands = cands.filter(c=>c.job_id===job.id);
      const total  = jCands.length;
      return {
        id:job.id, title:job.title, status:job.status, date:job.date,
        total_cv:total,
        cv_submitted:jCands.filter(c=>c.status==='CV Submitted').length,
        interview:jCands.filter(c=>c.status==='Interview').length,
        offer:jCands.filter(c=>c.status==='Offer Accepted').length,
        on_hold:jCands.filter(c=>c.status==='On Hold').length,
        rejected:jCands.filter(c=>c.status==='Rejected').length,
        conversion_rate: total ? Math.round(jCands.filter(c=>c.status==='Offer Accepted').length/total*100) : 0
      };
    });

    const totalCV = ccands.length;
    return { ...client,
      job_count:cjobs.length, open_jobs:cjobs.filter(j=>j.status==='open').length,
      total_candidates:totalCV,
      cv_submitted:ccands.filter(c=>c.status==='CV Submitted').length,
      interview:ccands.filter(c=>c.status==='Interview').length,
      offer:ccands.filter(c=>c.status==='Offer Accepted').length,
      on_hold:ccands.filter(c=>c.status==='On Hold').length,
      rejected:ccands.filter(c=>c.status==='Rejected').length,
      conversion_rate: totalCV ? Math.round(ccands.filter(c=>c.status==='Offer Accepted').length/totalCV*100) : 0,
      latest_job_date:latest?.date||null, days_since_job:daysSince,
      stale:daysSince!==null&&daysSince>=45,
      job_analytics: jobAnalytics
    };
  });

  const stats = {
    total:clients.length,
    enterprise:clients.filter(c=>c.company_type==='Enterprise').length,
    medium:clients.filter(c=>c.company_type==='Medium').length,
    small:clients.filter(c=>c.company_type==='Small').length,
    total_jobs:jobs.length, open_jobs:jobs.filter(j=>j.status==='open').length,
    closed_jobs:jobs.filter(j=>j.status==='closed').length,
    total_candidates:cands.length,
    offers_accepted:cands.filter(c=>c.status==='Offer Accepted').length,
    stale_accounts:clientsWithMetrics.filter(c=>c.stale).length,
    conversion_rate: cands.length ? Math.round(cands.filter(c=>c.status==='Offer Accepted').length/cands.length*100) : 0
  };

  res.json({ clients:clientsWithMetrics, stats });
});

module.exports = router;
