const express = require('express');
const ExcelJS = require('exceljs');
const multer  = require('multer');
const { db }  = require('../db/database');
const { requireAuth } = require('../middleware/auth');
const router  = express.Router();
const upload  = multer({ storage: multer.memoryStorage(), limits:{fileSize:5*1024*1024} });
router.use(requireAuth);

const liteCand = c => { const { resume, matching_report, ...r } = c;
  return { ...r, resume: resume?{name:resume.name}:null, matching_report: matching_report?{name:matching_report.name}:null }; };
router.get('/',    (req,res) => res.json(db.getCandidates(req.query.job_id).map(liteCand)));

// All candidates enriched with job + client context (for Candidate Management)
router.get('/all-with-context', (req,res) => {
  const jobs = db.getJobs();
  const clients = db.getClients();
  const cands = db.getCandidates();
  const enriched = cands.map(c => {
    const job = jobs.find(j=>j.id===c.job_id);
    const client = job ? clients.find(cl=>cl.id===job.client_id) : null;
    const { resume, matching_report, ...cLite } = c;
    return { ...cLite,
      resume: resume ? { name: resume.name } : null,
      matching_report: matching_report ? { name: matching_report.name } : null,
      job_title: job?.title || '—',
      job_status: job?.status || '—',
      client_id: client?.id || null,
      client_name: client?.name || '—'
    };
  });
  res.json(enriched);
});

function buildGlobalCandidateSheet(cands, jobs, clients){
  const wb = new ExcelJS.Workbook(); wb.creator='JobQlick RPO';
  const ws = wb.addWorksheet('Candidates',{views:[{freezeRows:1}]});
  ws.columns = [
    {header:'Name',key:'name',width:22},{header:'Job',key:'job',width:24},{header:'Client',key:'client',width:22},
    {header:'Status',key:'status',width:15},{header:'Recruiter',key:'recruiter',width:18},
    {header:'Date Added',key:'date',width:13},{header:'Region',key:'region',width:14},
    {header:'Email',key:'contact',width:24},{header:'Phone',key:'phone',width:16},
    {header:'Designation',key:'designation',width:20},{header:'Organisation',key:'org',width:20},
    {header:'Experience',key:'experience',width:12},{header:'Current CTC',key:'ctc_fixed',width:14},
    {header:'Expected CTC',key:'expected_ctc',width:14},{header:'Notice',key:'notice',width:12},
    {header:'LinkedIn',key:'linkedin',width:28},{header:'Match Score',key:'match_score',width:12},
    {header:'Brief',key:'brief',width:40},
  ];
  ws.getRow(1).eachCell(cell=>{cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF1E6FBF'}};cell.font={color:{argb:'FFFFFFFF'},bold:true};});
  cands.forEach((c,i)=>{
    const job = jobs.find(j=>j.id===c.job_id);
    const client = job ? clients.find(cl=>cl.id===job.client_id) : null;
    const row=ws.addRow({name:c.name,job:job?.title||'—',client:client?.name||'—',status:c.status,recruiter:c.recruiter_name||'',
      date:c.date,region:(c.regions||[c.region]).filter(Boolean).join(', '),contact:c.contact,phone:c.phone,
      designation:c.designation,org:c.org,experience:c.experience,ctc_fixed:c.ctc_fixed,expected_ctc:c.expected_ctc,
      notice:c.notice,linkedin:c.linkedin,match_score:c.match_score||'',brief:c.brief||''});
    if(i%2===1) row.eachCell(cell=>{cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFF8FAFC'}};});
  });
  return wb;
}

function filterCandsByIds(cands, idsParam){
  if(!idsParam) return cands;
  const idSet = new Set(String(idsParam).split(',').map(x=>Number(x.trim())).filter(Boolean));
  return idSet.size ? cands.filter(c=>idSet.has(c.id)) : cands;
}

// Global candidate export — Excel only
router.get('/export-all', async (req,res) => {
  try{
    const cands = filterCandsByIds(db.getCandidates(), req.query.ids);
    const wb = buildGlobalCandidateSheet(cands, db.getJobs(), db.getClients());
    res.setHeader('Content-Disposition','attachment; filename="all_candidates.xlsx"');
    res.setHeader('Content-Type','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    await wb.xlsx.write(res); res.end();
  }catch(e){ if(!res.headersSent) res.status(500).json({error:'Export failed: '+e.message}); }
});

// Global candidate export — ZIP with CVs and match reports
router.get('/export-all-zip', async (req,res) => {
  try{
    const archiver = require('archiver');
    const cands = filterCandsByIds(db.getCandidates(), req.query.ids);
    const wb = buildGlobalCandidateSheet(cands, db.getJobs(), db.getClients());
    const xlsxBuf = await wb.xlsx.writeBuffer();
    res.setHeader('Content-Disposition','attachment; filename="all_candidates_bundle.zip"');
    res.setHeader('Content-Type','application/zip');
    const archive = archiver('zip',{ zlib:{level:9} });
    archive.on('error',()=>{ try{res.status(500).end();}catch{} });
    archive.pipe(res);
    archive.append(Buffer.from(xlsxBuf), { name:'all_candidates.xlsx' });
    const seen={};
    cands.forEach(c=>{
      let folder=(c.name||`candidate_${c.id}`).replace(/[^a-z0-9 _-]/gi,'').trim()||`candidate_${c.id}`;
      if(seen[folder]) folder=`${folder}_${c.id}`; seen[folder]=true;
      if(c.resume&&c.resume.base64) archive.append(Buffer.from(c.resume.base64,'base64'),{name:`${folder}/CV_${c.resume.name||'resume'}`});
      if(c.matching_report&&c.matching_report.base64) archive.append(Buffer.from(c.matching_report.base64,'base64'),{name:`${folder}/MatchReport_${c.matching_report.name||'report'}`});
    });
    await archive.finalize();
  }catch(e){ if(!res.headersSent) res.status(500).json({error:'Export failed: '+e.message}); }
});
router.get('/:id', (req,res) => { const c=db.getCandidateById(Number(req.params.id)); c?res.json(c):res.status(404).json({error:'Not found'}); });
router.get('/:id/logs', (req,res) => res.json(db.getCandidateLogs(Number(req.params.id))));

router.post('/', (req,res) => {
  const { job_id, name } = req.body;
  if (!job_id||!name) return res.status(400).json({error:'job_id and name required'});
  const job = db.getJobById(Number(job_id));
  if (!job) return res.status(404).json({error:'Job not found'});
  if (job.status==='closed') return res.status(400).json({error:'Job is closed'});
  // A junior recruiter can only add candidates to jobs assigned to them
  if (req.session.role==='junior_recruiter' && !(job.assigned_to||[]).includes(req.session.userId)) {
    return res.status(403).json({error:'You can only add candidates to jobs assigned to you'});
  }
  res.status(201).json(db.createCandidate({ ...req.body, job_id:Number(job_id), created_by:req.session.userId, _actor:req.session.fullName }));
});

router.put('/:id', (req,res) => {
  const id=Number(req.params.id); const c=db.getCandidateById(id);
  if (!c) return res.status(404).json({error:'Not found'});
  res.json(db.updateCandidate(id, { ...req.body, _actor:req.session.fullName }));
});

router.delete('/:id', (req,res) => { db.deleteCandidate(Number(req.params.id)); res.json({success:true}); });

// ── RESUME / REPORT ───────────────────────────────────────────
router.post('/:id/resume', upload.single('file'), (req,res) => {
  const id=Number(req.params.id); const c=db.getCandidateById(id);
  if (!c) return res.status(404).json({error:'Not found'});
  if (!req.file) return res.status(400).json({error:'No file'});
  if (req.file.size>5*1024*1024) return res.status(400).json({error:'Max 5MB'});
  db.updateCandidate(id,{resume:{base64:req.file.buffer.toString('base64'),mime:req.file.mimetype,name:req.file.originalname,uploaded_at:new Date().toISOString()}});
  res.json({success:true,name:req.file.originalname});
});
router.delete('/:id/resume', (req,res) => { db.updateCandidate(Number(req.params.id),{resume:null}); res.json({success:true}); });

router.post('/:id/matching-report', upload.single('file'), (req,res) => {
  const id=Number(req.params.id); const c=db.getCandidateById(id);
  if (!c) return res.status(404).json({error:'Not found'});
  if (!req.file) return res.status(400).json({error:'No file'});
  db.updateCandidate(id,{matching_report:{base64:req.file.buffer.toString('base64'),mime:req.file.mimetype,name:req.file.originalname,uploaded_at:new Date().toISOString()}});
  res.json({success:true,name:req.file.originalname});
});
router.delete('/:id/matching-report', (req,res) => { db.updateCandidate(Number(req.params.id),{matching_report:null}); res.json({success:true}); });

router.get('/:id/resume/download', (req,res) => {
  const c=db.getCandidateById(Number(req.params.id));
  if (!c||!c.resume) return res.status(404).json({error:'Not found'});
  res.setHeader('Content-Disposition',`attachment; filename="${c.resume.name}"`);
  res.setHeader('Content-Type',c.resume.mime||'application/pdf');
  res.send(Buffer.from(c.resume.base64,'base64'));
});
router.get('/:id/matching-report/download', (req,res) => {
  const c=db.getCandidateById(Number(req.params.id));
  if (!c||!c.matching_report) return res.status(404).json({error:'Not found'});
  res.setHeader('Content-Disposition',`attachment; filename="${c.matching_report.name}"`);
  res.setHeader('Content-Type',c.matching_report.mime||'application/pdf');
  res.send(Buffer.from(c.matching_report.base64,'base64'));
});

// ── BULK OPERATIONS ───────────────────────────────────────────
router.post('/bulk-delete', (req,res) => {
  const { ids } = req.body;
  if (!Array.isArray(ids) || !ids.length) return res.status(400).json({error:'No candidates selected'});
  let deleted = 0;
  ids.forEach(id => { db.deleteCandidate(Number(id)); deleted++; });
  res.json({ success:true, deleted });
});

router.post('/bulk-status', (req,res) => {
  const { ids, status } = req.body;
  if (!Array.isArray(ids) || !ids.length) return res.status(400).json({error:'No candidates selected'});
  if (!status) return res.status(400).json({error:'Status required'});
  let updated = 0;
  ids.forEach(id => { if (db.getCandidateById(Number(id))) { db.updateCandidate(Number(id), { status, _actor:req.session.fullName }); updated++; } });
  res.json({ success:true, updated });
});

module.exports = router;
