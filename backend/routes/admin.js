const express = require('express');
const bcrypt  = require('bcryptjs');
const { db }  = require('../db/database');
const { requireAuth, requireSuperAdmin, requireAdminOrAbove } = require('../middleware/auth');
const router  = express.Router();

const VALID_ROLES = ['admin','head_account_manager','account_manager','head_operations_manager','senior_recruiter','junior_recruiter','senior_lead_generator','junior_lead_generator'];
const ROLE_LABELS = { admin:'Admin', head_account_manager:'Head Account Manager', account_manager:'Account Manager', head_operations_manager:'Head Operations Manager', senior_recruiter:'Senior Recruiter', junior_recruiter:'Junior Recruiter', senior_lead_generator:'Senior Lead Generator', junior_lead_generator:'Junior Lead Generator' };

// ── PUBLIC: any logged-in user can fetch users by role (for dropdowns) ──
router.get('/users-by-role', requireAuth, (req, res) => {
  const { role } = req.query;
  let users = db.getUsers().filter(u => u.is_active && u.role !== 'super_admin');
  if (role) {
    // Support comma-separated roles: ?role=junior_recruiter,senior_recruiter
    const roles = role.split(',').map(r=>r.trim());
    users = users.filter(u => roles.includes(u.role));
  }
  res.json(users.map(u => ({ id:u.id, full_name:u.full_name, email:u.email, role:u.role, role_label:ROLE_LABELS[u.role]||u.role })));
});

// ── All routes below require super admin ────────────────────────
router.use(requireAuth, requireAdminOrAbove);

router.get('/users', (req, res) => {
  res.json(db.getUsers().map(u => ({ ...u, password:undefined })));
});

router.post('/users', (req, res) => {
  const { email, full_name, password, role } = req.body;
  if (!email||!full_name||!password) return res.status(400).json({ error:'Email, name and password required' });
  if (password.length < 6) return res.status(400).json({ error:'Min 6 characters' });
  if (db.getUserByEmail(email)) return res.status(409).json({ error:'Email already exists' });
  const u = db.createUser({
    email, full_name,
    username: email.split('@')[0].toLowerCase(),
    password: bcrypt.hashSync(password,10),
    role: VALID_ROLES.includes(role) ? role : 'junior_recruiter'
  });
  res.status(201).json({ ...u, password:undefined });
});

router.put('/users/:id', (req, res) => {
  const id = Number(req.params.id);
  const user = db.getUserById(id);
  if (!user) return res.status(404).json({ error:'Not found' });
  if (user.role==='super_admin') return res.status(403).json({ error:'Cannot modify super admin' });
  const { full_name, role, is_active, password } = req.body;
  const upd = { full_name:full_name||user.full_name, role:VALID_ROLES.includes(role)?role:user.role, is_active:is_active?1:0 };
  if (password&&password.length>=6) upd.password = bcrypt.hashSync(password,10);
  const u = db.updateUser(id, upd);
  res.json({ ...u, password:undefined });
});

router.delete('/users/:id', (req, res) => {
  const id = Number(req.params.id);
  const user = db.getUserById(id);
  if (!user) return res.status(404).json({ error:'Not found' });
  if (user.role==='super_admin') return res.status(403).json({ error:'Cannot delete super admin' });
  db.updateUser(id, { is_active:0 });
  res.json({ success:true });
});

router.get('/stats', (req, res) => {
  const users = db.getUsers();
  const byRole = {};
  VALID_ROLES.forEach(r => byRole[r] = users.filter(u=>u.role===r&&u.is_active).length);
  res.json({
    total_users: users.filter(u=>u.is_active&&u.role!=='super_admin').length,
    by_role: byRole,
    recent_logins: users.filter(u=>u.last_login)
      .sort((a,b)=>new Date(b.last_login)-new Date(a.last_login)).slice(0,10)
      .map(u=>({ email:u.email, full_name:u.full_name, role:u.role, role_label:ROLE_LABELS[u.role]||u.role, last_login:u.last_login }))
  });
});

// ── ANALYTICS ───────────────────────────────────────────────────
router.get('/analytics', (req, res) => {
  const clients    = db.getClients();
  const jobs       = db.getJobs();
  const candidates = db.getCandidates();
  const leads      = db.getLeads();

  const candStatuses = ['CV Submitted','HR Feedback Pending','In Interview Process','Offer Accepted','Rejected','On Hold'];
  const pipeline = candStatuses.map(s => ({ status:s, count:candidates.filter(c=>c.status===s).length }));

  const leadStatuses = ['No Call','In Conversation','Meeting Completed / Proposal Sent','Converted & First Job','Future Closure','Rejected / Lost'];
  const leadFunnel = leadStatuses.map(s => ({ status:s, count:leads.filter(l=>l.status===s).length }));

  const clientsByType = ['Enterprise','Medium','Small'].map(t => ({ type:t, count:clients.filter(c=>c.company_type===t).length }));

  res.json({
    pipeline, leadFunnel, clientsByType,
    totals:{
      clients:clients.length, jobs:jobs.length, candidates:candidates.length, leads:leads.length,
      open_jobs:jobs.filter(j=>j.status==='open').length,
      converted_leads:leads.filter(l=>l.status==='Converted & First Job Received').length
    }
  });
});

// ── RECRUITER ANALYTICS (fixed — uses date field not created_at) ─
router.get('/recruiter-analytics', (req, res) => {
  const candidates = db.getCandidates();
  const jobs       = db.getJobs();
  const clients    = db.getClients();
  // Include recruiter + senior_recruiter roles
  const recruiters = db.getUsers().filter(u=>['junior_recruiter','senior_recruiter'].includes(u.role)&&u.is_active);

  const days = [];
  for (let i=29;i>=0;i--){ const d=new Date(); d.setDate(d.getDate()-i); days.push(d.toISOString().split('T')[0]); }

  const recruiterStats = recruiters.map(r => {
    const rCands   = candidates.filter(c=>c.recruiter_id===r.id);
    const offered  = rCands.filter(c=>c.status==='Offer Accepted').length;
    const on_hold  = rCands.filter(c=>c.status==='On Hold').length;
    const rejected = rCands.filter(c=>c.status==='Rejected').length;
    const interview= rCands.filter(c=>c.status==='Interview').length;
    const cvSub    = rCands.filter(c=>c.status==='CV Submitted').length;

    // Assigned jobs (jobs where assigned_to includes this user)
    const assignedJobs = jobs.filter(j=>(j.assigned_to||[]).includes(r.id));

    return {
      id:r.id, name:r.full_name, email:r.email, role:r.role, role_label:ROLE_LABELS[r.role]||r.role,
      total:rCands.length, cv_submitted:cvSub, interview, offer_accepted:offered, on_hold, rejected,
      assigned_jobs: assignedJobs.length,
      conversion_rate: rCands.length ? Math.round(offered/rCands.length*100) : 0,
      reject_rate: rCands.length ? Math.round(rejected/rCands.length*100) : 0,
      // Last 7 days by candidate date field (user-entered, backdate-aware)
      last7: days.slice(-7).map(ds => ({
        date:ds,
        label:new Date(ds).toLocaleDateString('en-IN',{weekday:'short'}),
        count:rCands.filter(c=>c.date===ds).length
      })),
      last30: days.map(ds => rCands.filter(c=>c.date===ds).length)
    };
  }).sort((a,b)=>b.total-a.total);

  res.json({
    dayLabels: days.map(ds=>new Date(ds).toLocaleDateString('en-IN',{month:'short',day:'numeric'})),
    recruiterStats
  });
});

module.exports = router;
