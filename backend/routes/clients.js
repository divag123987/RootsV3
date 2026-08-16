const express = require('express');
const { db }  = require('../db/database');
const { requireAuth } = require('../middleware/auth');
const router  = express.Router();
router.use(requireAuth);

// Account managers see only the accounts assigned to them; heads/admins see all
function visibleClients(session){
  const all = db.getClients();
  if (session.role === 'account_manager') return all.filter(c => c.poc_id === session.userId);
  return all;
}
router.get('/',     (req,res) => res.json(visibleClients(req.session)));
router.get('/:id',  (req,res) => { const c=db.getClientById(Number(req.params.id)); c?res.json(c):res.status(404).json({error:'Not found'}); });

// Read-only activity log view (job postings = account management timeline)
router.get('/:id/logs', (req,res) => {
  const logs = db.getClientLogs(Number(req.params.id));
  res.json(logs.sort((a,b)=>new Date(b.created_at)-new Date(a.created_at)));
});

router.post('/', (req,res) => {
  const { name } = req.body;
  // Only the company name is required — the rest feeds the Complete % score
  if (!name) return res.status(400).json({ error:'Company name is required' });
  res.status(201).json(db.createClient({ ...req.body, created_by:req.session.userId, _actor:req.session.fullName }));
});

router.put('/:id', (req,res) => {
  const id=Number(req.params.id);
  const c=db.getClientById(id);
  if (!c) return res.status(404).json({error:'Not found'});
  res.json(db.updateClient(id, { ...req.body, _actor:req.session.fullName }));
});

router.delete('/:id', (req,res) => { db.deleteClient(Number(req.params.id)); res.json({success:true}); });
module.exports = router;
