const express  = require('express');
const ExcelJS  = require('exceljs');
const multer   = require('multer');
const { db }   = require('../db/database');
const { requireAuth } = require('../middleware/auth');
const router   = express.Router();
const upload   = multer({ storage: multer.memoryStorage(), limits:{fileSize:10*1024*1024} });
router.use(requireAuth);

const JD_MIMES = [
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
];

// Upload JD file (PDF, Word or Excel)
router.post('/:id/jd', upload.single('file'), (req,res) => {
  const id=Number(req.params.id); const job=db.getJobById(id);
  if(!job) return res.status(404).json({error:'Not found'});
  if(!req.file) return res.status(400).json({error:'No file uploaded'});
  const nameLc=(req.file.originalname||'').toLowerCase();
  const okExt=/\.(pdf|docx?|xlsx?)$/.test(nameLc);
  if(!JD_MIMES.includes(req.file.mimetype) && !okExt)
    return res.status(400).json({error:'Only PDF, Word (.doc/.docx) and Excel (.xls/.xlsx) files are allowed'});
  db.updateJob(id,{ jd_file:{ base64:req.file.buffer.toString('base64'), mime:req.file.mimetype, name:req.file.originalname, uploaded_at:new Date().toISOString() } });
  res.json({ success:true, name:req.file.originalname });
});
router.get('/:id/jd/download', (req,res) => {
  const job=db.getJobById(Number(req.params.id));
  if(!job||!job.jd_file) return res.status(404).json({error:'No JD file'});
  res.setHeader('Content-Disposition',`attachment; filename="${job.jd_file.name}"`);
  res.setHeader('Content-Type',job.jd_file.mime||'application/octet-stream');
  res.send(Buffer.from(job.jd_file.base64,'base64'));
});

const PRESCREEN_MIMES = [
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
];

// Upload pre-screening questions file (PDF or Word only)
router.post('/:id/prescreen', upload.single('file'), (req,res) => {
  const id=Number(req.params.id); const job=db.getJobById(id);
  if(!job) return res.status(404).json({error:'Not found'});
  if(!req.file) return res.status(400).json({error:'No file uploaded'});
  const nameLc=(req.file.originalname||'').toLowerCase();
  const okExt=/\.(pdf|docx?)$/.test(nameLc);
  if(!PRESCREEN_MIMES.includes(req.file.mimetype) && !okExt)
    return res.status(400).json({error:'Only PDF and Word (.doc/.docx) files are allowed'});
  db.updateJob(id,{ prescreen_file:{ base64:req.file.buffer.toString('base64'), mime:req.file.mimetype, name:req.file.originalname, uploaded_at:new Date().toISOString() } });
  res.json({ success:true, name:req.file.originalname });
});
router.get('/:id/prescreen/download', (req,res) => {
  const job=db.getJobById(Number(req.params.id));
  if(!job||!job.prescreen_file) return res.status(404).json({error:'No pre-screening file'});
  res.setHeader('Content-Disposition',`attachment; filename="${job.prescreen_file.name}"`);
  res.setHeader('Content-Type',job.prescreen_file.mime||'application/octet-stream');
  res.send(Buffer.from(job.prescreen_file.base64,'base64'));
});
router.delete('/:id/prescreen', (req,res) => {
  const id=Number(req.params.id); const job=db.getJobById(id);
  if(!job) return res.status(404).json({error:'Not found'});
  db.updateJob(id,{ prescreen_file:null });
  res.json({ success:true });
});

const liteJob = j => { const { jd_file, prescreen_file, ...r } = j;
  return { ...r, jd_file: jd_file?{name:jd_file.name}:null, prescreen_file: prescreen_file?{name:prescreen_file.name}:null }; };
router.get('/', (req,res) => {
  let jobs = db.getJobs(req.query.client_id).map(liteJob);
  // Junior recruiters only see jobs assigned to them
  if (req.session.role==='junior_recruiter') {
    jobs = jobs.filter(j => (j.assigned_to||[]).includes(req.session.userId));
  }
  // Account managers only see jobs belonging to their own accounts
  if (req.session.role==='account_manager') {
    const mine = new Set(db.getClients().filter(c=>c.poc_id===req.session.userId).map(c=>c.id));
    jobs = jobs.filter(j => mine.has(j.client_id));
  }
  res.json(jobs);
});
router.get('/bulk-template', async (req,res) => {
  try{
    const ExcelJS=require('exceljs');
    const wb=new ExcelJS.Workbook(); wb.creator='JobQlick';
    const ws=wb.addWorksheet('Jobs');
    ws.columns=[{header:'Client Name',key:'client',width:26},{header:'Job Title',key:'title',width:28},
      {header:'Date',key:'date',width:14},{header:'Salary',key:'salary',width:18},
      {header:'Location',key:'location',width:20},{header:'Positions',key:'positions',width:12}];
    ws.getRow(1).eachCell(c=>{c.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF1E5F9E'}};c.font={color:{argb:'FFFFFFFF'},bold:true};});
    ws.addRow({client:'Acme Corp',title:'Java Developer',date:new Date().toISOString().split('T')[0],salary:'12-18 LPA',location:'Gurgaon',positions:2});
    res.setHeader('Content-Disposition','attachment; filename="jobs_template.xlsx"');
    res.setHeader('Content-Type','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    await wb.xlsx.write(res); res.end();
  }catch(e){ if(!res.headersSent) res.status(500).json({error:e.message}); }
});
router.get('/:id', (req,res) => { const j=db.getJobById(Number(req.params.id)); j?res.json(j):res.status(404).json({error:'Not found'}); });
router.get('/:id/logs', (req,res) => res.json(db.getJobLogs(Number(req.params.id))));

router.post('/', (req,res) => {
  if (!['senior_recruiter','head_operations_manager','admin','super_admin'].includes(req.session.role))
    return res.status(403).json({error:'Only Senior Recruiters and Admins can add jobs'});
  const { client_id, title, date } = req.body;
  if (!client_id||!title||!date) return res.status(400).json({error:'Client, title and date are required'});
  res.status(201).json(db.createJob({ ...req.body, client_id:Number(client_id), created_by:req.session.userId, _actor:req.session.fullName }));
});

// ── JOB BULK UPLOAD (Excel) — senior recruiter / head ops only ──
router.post('/bulk-upload', upload.single('file'), async (req,res) => {
  if(!['senior_recruiter','head_operations_manager','admin','super_admin'].includes(req.session.role))
    return res.status(403).json({error:'Only Senior Recruiters and above can bulk upload jobs'});
  if(!req.file) return res.status(400).json({error:'No file uploaded'});
  try{
    const ExcelJS=require('exceljs');
    const wb=new ExcelJS.Workbook(); await wb.xlsx.load(req.file.buffer);
    const ws=wb.getWorksheet('Jobs')||wb.worksheets[0];
    if(!ws) return res.status(400).json({error:'No worksheet found'});
    const hdr={}; ws.getRow(1).eachCell((c,i)=>{hdr[String(c.value||'').trim().toLowerCase()]=i;});
    const val=(row,k)=>{const i=hdr[k]; if(!i)return ''; const v=row.getCell(i).value;
      if(v==null)return ''; if(v instanceof Date)return v.toISOString().split('T')[0];
      if(typeof v==='object'&&v.text)return String(v.text).trim(); return String(v).trim();};
    const clients=db.getClients();
    const out={added:0,skipped:0,errors:[]};
    for(let r=2;r<=ws.rowCount;r++){
      const row=ws.getRow(r);
      const cname=val(row,'client name'), title=val(row,'job title');
      if(!cname&&!title) continue;
      const cl=clients.find(c=>c.name.toLowerCase()===cname.toLowerCase());
      if(!cl||!title){ out.skipped++; continue; }
      const loc=val(row,'location'), cnt=Number(val(row,'positions'))||1;
      try{
        db.createJob({ client_id:cl.id, title, date:val(row,'date')||new Date().toISOString().split('T')[0],
          salary:val(row,'salary'), positions: loc?[{location:loc,count:cnt}]:[],
          assigned_to:[], assigned_to_names:[], accept_cvs:true,
          created_by:req.session.userId, _actor:req.session.fullName });
        out.added++;
      }catch(e){ out.errors.push(`Row ${r}: ${e.message}`); }
    }
    res.json(out);
  }catch(e){ res.status(500).json({error:'Bulk upload failed: '+e.message}); }
});

const canManageJobs = (role) => ['senior_recruiter','head_operations_manager','admin','super_admin'].includes(role);

router.put('/:id', (req,res) => {
  if (!canManageJobs(req.session.role)) return res.status(403).json({error:'Only Senior Recruiters can edit jobs'});
  const id=Number(req.params.id); const j=db.getJobById(id);
  if (!j) return res.status(404).json({error:'Not found'});
  res.json(db.updateJob(id, { ...req.body, _actor:req.session.fullName }));
});

router.delete('/:id', (req,res) => {
  if (!canManageJobs(req.session.role)) return res.status(403).json({error:'Only Senior Recruiters can delete jobs'});
  db.deleteJob(Number(req.params.id)); res.json({success:true});
});

// Close specific location(s) of a job. If all locations become closed, the job is fully closed.
// Toggle / set a job's priority flag (pins it to the Priority Jobs tab)
router.post('/:id/priority', (req,res) => {
  const id=Number(req.params.id); const job=db.getJobById(id);
  if(!job) return res.status(404).json({error:'Not found'});
  const flag = req.body.is_priority===undefined ? !job.is_priority : !!req.body.is_priority;
  const updated = db.updateJob(id, { is_priority: flag });
  res.json({ success:true, is_priority: updated.is_priority });
});

router.post('/:id/close-locations', (req,res) => {
  if (!canManageJobs(req.session.role)) return res.status(403).json({error:'Only Senior Recruiters can close jobs'});
  const id=Number(req.params.id); const job=db.getJobById(id);
  if(!job) return res.status(404).json({error:'Not found'});
  const { locations } = req.body;
  if(!Array.isArray(locations)||!locations.length) return res.status(400).json({error:'No locations selected'});
  const allLocs = (job.positions||[]).map(p=>p.location);
  const closed = Array.from(new Set([...(job.closed_locations||[]), ...locations.filter(l=>allLocs.includes(l))]));
  const fully = allLocs.length>0 && allLocs.every(l=>closed.includes(l));
  db.updateJob(id, {
    closed_locations: closed,
    status: fully ? 'closed' : job.status,
    _actor: req.session.fullName
  });
  // Activity log
  db.createJobLog({ job_id:id, type:'status_change',
    note: fully ? `Job fully closed (all locations)` : `Closed location(s): ${locations.join(', ')}`,
    ref_user: req.session.fullName });
  res.json({ success:true, closed_locations:closed, fully_closed:fully });
});

// Reopen specific location(s). Removes them from closed_locations and reopens the job if it was closed.
router.post('/:id/reopen-locations', (req,res) => {
  if (!canManageJobs(req.session.role)) return res.status(403).json({error:'Only Senior Recruiters can reopen jobs'});
  const id=Number(req.params.id); const job=db.getJobById(id);
  if(!job) return res.status(404).json({error:'Not found'});
  const { locations } = req.body;
  if(!Array.isArray(locations)||!locations.length) return res.status(400).json({error:'No locations selected'});
  const closed = (job.closed_locations||[]).filter(l=>!locations.includes(l));
  db.updateJob(id, {
    closed_locations: closed,
    status: 'open', // reopening any location reopens the job
    _actor: req.session.fullName
  });
  db.createJobLog({ job_id:id, type:'status_change',
    note:`Reopened location(s): ${locations.join(', ')}`, ref_user: req.session.fullName });
  res.json({ success:true, closed_locations:closed });
});

// Assign recruiter(s) to job
router.post('/:id/assign', (req,res) => {
  const id = Number(req.params.id); const job = db.getJobById(id);
  if (!job) return res.status(404).json({error:'Not found'});
  const { recruiter_ids, recruiter_names } = req.body;
  db.createJobLog({ job_id:id, type:'assigned', note:`Assigned to: ${(recruiter_names||[]).join(', ')||'Unassigned'}`, ref_user:req.session.fullName });
  res.json(db.updateJob(id, { assigned_to:recruiter_ids||[], assigned_to_names:recruiter_names||[], _actor:req.session.fullName }));
});

// Candidate Excel export for a job
// Build the candidate Excel workbook buffer for a job (optionally filtered to ids)
async function buildCandidateWorkbook(job, cands){
  const wb = new ExcelJS.Workbook(); wb.creator='JobQlick RPO';
  const ws = wb.addWorksheet('Candidates',{views:[{freezeRows:1}]});
  ws.columns = [
    {header:'Name',key:'name',width:22},{header:'Status',key:'status',width:16},
    {header:'Date Added',key:'date',width:14},{header:'Recruiter',key:'recruiter',width:18},
    {header:'Region',key:'region',width:14},{header:'Email',key:'contact',width:24},
    {header:'Phone',key:'phone',width:16},{header:'Designation',key:'designation',width:22},
    {header:'Organisation',key:'org',width:22},{header:'Experience',key:'experience',width:12},
    {header:'Current Location',key:'location',width:14},{header:'Notice Period',key:'notice',width:14},
    {header:'Current CTC',key:'ctc_fixed',width:14},{header:'Expected CTC',key:'expected_ctc',width:14},
    {header:'LinkedIn',key:'linkedin',width:28},{header:'Match Score',key:'match_score',width:12},
    {header:'Brief',key:'brief',width:40},
  ];
  ws.getRow(1).eachCell(cell=>{cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF1E6FBF'}};cell.font={color:{argb:'FFFFFFFF'},bold:true};});
  cands.forEach((c,i)=>{
    const row=ws.addRow({name:c.name,status:c.status,date:c.date,recruiter:c.recruiter_name||'',region:(c.regions||[c.region]).filter(Boolean).join(', '),contact:c.contact,phone:c.phone,designation:c.designation,org:c.org,experience:c.experience,location:c.location,notice:c.notice,ctc_fixed:c.ctc_fixed,expected_ctc:c.expected_ctc,linkedin:c.linkedin,match_score:c.match_score||'',brief:c.brief||''});
    if(i%2===1) row.eachCell(cell=>{cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFF8FAFC'}};});
  });
  return wb;
}

function filterCandsByIds(cands, idsParam){
  if (!idsParam) return cands;
  const idSet = new Set(String(idsParam).split(',').map(x=>Number(x.trim())).filter(Boolean));
  return idSet.size ? cands.filter(c=>idSet.has(c.id)) : cands;
}

router.get('/:id/excel', async (req,res) => {
  try {
    const job = db.getJobById(Number(req.params.id));
    if (!job) return res.status(404).json({error:'Not found'});
    const cands = filterCandsByIds(db.getCandidates(req.params.id), req.query.ids);
    const wb = await buildCandidateWorkbook(job, cands);
    res.setHeader('Content-Disposition',`attachment; filename="${job.title.replace(/[^a-z0-9]/gi,'_')}_candidates.xlsx"`);
    res.setHeader('Content-Type','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    await wb.xlsx.write(res); res.end();
  } catch(e) { res.status(500).json({error:'Export failed: '+e.message}); }
});

// Export candidates as a ZIP bundle: Excel + each candidate's CV and match report
router.get('/:id/excel-zip', async (req,res) => {
  try {
    const archiver = require('archiver');
    const job = db.getJobById(Number(req.params.id));
    if (!job) return res.status(404).json({error:'Not found'});
    const cands = filterCandsByIds(db.getCandidates(req.params.id), req.query.ids);
    const wb = await buildCandidateWorkbook(job, cands);
    const xlsxBuf = await wb.xlsx.writeBuffer();

    const safeJob = job.title.replace(/[^a-z0-9]/gi,'_');
    res.setHeader('Content-Disposition',`attachment; filename="${safeJob}_candidates_bundle.zip"`);
    res.setHeader('Content-Type','application/zip');

    const archive = archiver('zip', { zlib:{ level:9 } });
    archive.on('error', err=>{ try{res.status(500).end();}catch{} });
    archive.pipe(res);

    // Excel summary at root
    archive.append(Buffer.from(xlsxBuf), { name:`${safeJob}_candidates.xlsx` });

    // Per-candidate CV + match report in a folder each
    const seen = {};
    cands.forEach(c=>{
      let folder = (c.name||`candidate_${c.id}`).replace(/[^a-z0-9 _-]/gi,'').trim() || `candidate_${c.id}`;
      if (seen[folder]) folder = `${folder}_${c.id}`; seen[folder]=true;
      if (c.resume && c.resume.base64){
        archive.append(Buffer.from(c.resume.base64,'base64'), { name:`${folder}/CV_${c.resume.name||'resume'}` });
      }
      if (c.matching_report && c.matching_report.base64){
        archive.append(Buffer.from(c.matching_report.base64,'base64'), { name:`${folder}/MatchReport_${c.matching_report.name||'report'}` });
      }
    });

    await archive.finalize();
  } catch(e) { if(!res.headersSent) res.status(500).json({error:'Export failed: '+e.message}); }
});


router.get('/client/:clientId/excel', async (req,res) => {
  try {
    const client = db.getClientById(Number(req.params.clientId));
    if (!client) return res.status(404).json({error:'Not found'});
    const jobs = db.getJobs(req.params.clientId);
    const STAGES = ['CV Submitted','HR Feedback Pending','In Interview Process','Offer Accepted','Rejected','On Hold'];

    const wb = new ExcelJS.Workbook();
    wb.creator = 'JobQlick RPO';
    wb.created = new Date();

    const HEADER_FILL = { type:'pattern', pattern:'solid', fgColor:{argb:'FF1E6FBF'} };
    const HEADER_FONT = { color:{argb:'FFFFFFFF'}, bold:true, size:11 };
    const TITLE_FONT  = { bold:true, size:14, color:{argb:'FF16A34A'} };
    const thinBorder  = { top:{style:'thin',color:{argb:'FFE2E8F0'}}, left:{style:'thin',color:{argb:'FFE2E8F0'}}, bottom:{style:'thin',color:{argb:'FFE2E8F0'}}, right:{style:'thin',color:{argb:'FFE2E8F0'}} };
    const styleHeaderRow = (row)=>row.eachCell(c=>{ c.fill=HEADER_FILL; c.font=HEADER_FONT; c.alignment={vertical:'middle'}; c.border=thinBorder; });
    const zebra = (row,i)=>{ if(i%2===1) row.eachCell(c=>{ if(!c.fill||c.fill.pattern!=='solid') c.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFF8FAFC'}}; }); row.eachCell(c=>c.border=thinBorder); };

    // Precompute per-job stats
    const jobStats = jobs.map(job=>{
      const cands = db.getCandidates(job.id);
      const byStage = {}; STAGES.forEach(s=>byStage[s]=cands.filter(c=>c.status===s).length);
      const positionsTotal = (job.positions||[]).reduce((s,p)=>s+Number(p.count||0),0);
      return { job, cands, byStage, total:cands.length, positionsTotal };
    });

    // ── SHEET 1: MASTER SUMMARY ──
    const ws1 = wb.addWorksheet('Master Summary', {views:[{showGridLines:false}]});
    ws1.mergeCells('A1:H1');
    ws1.getCell('A1').value = `${client.name} — Recruitment Report`;
    ws1.getCell('A1').font = TITLE_FONT;
    ws1.getCell('A2').value = `Type: ${client.company_type||'—'}   |   POC: ${client.poc_name||'—'}   |   Generated: ${new Date().toLocaleDateString('en-IN')}`;
    ws1.getCell('A2').font = { size:10, color:{argb:'FF64748B'} };

    // Overall totals
    const totalCVs = jobStats.reduce((s,j)=>s+j.total,0);
    const overall = {}; STAGES.forEach(s=>overall[s]=jobStats.reduce((sum,j)=>sum+j.byStage[s],0));

    const hdr1 = ws1.getRow(4); hdr1.values = ['Total Jobs','Open Jobs','Closed Jobs','Total CVs', ...STAGES]; styleHeaderRow(hdr1);
    const sumRow = ws1.getRow(5);
    sumRow.values = [
      jobs.length, jobs.filter(j=>j.status==='open').length,
      jobs.filter(j=>j.status==='closed').length, totalCVs,
      ...STAGES.map(s=>overall[s])
    ];
    sumRow.eachCell(c=>{ c.border=thinBorder; c.font={bold:true}; });
    ws1.columns.forEach((col,i)=>{ col.width = i===0?16:14; });

    // Per-job master table
    const mh = ws1.getRow(7); mh.values = ['Job Title','Status','Open Positions','Total CVs', ...STAGES, 'Conversion %']; styleHeaderRow(mh);
    let r1 = 8;
    jobStats.forEach((js,i)=>{
      const conv = js.total ? Math.round(js.byStage['Offer Accepted']/js.total*100) : 0;
      const r = ws1.getRow(r1++);
      r.values = [ js.job.title, js.job.status, js.positionsTotal, js.total, ...STAGES.map(s=>js.byStage[s]), conv+'%' ];
      zebra(r,i);
    });

    // ── ONE SHEET PER JOB (with full candidate details) ──
    const usedNames = { 'Master Summary':true };
    const safeSheetName = (raw, idx) => {
      // Excel sheet names: max 31 chars, no : \ / ? * [ ]
      let base = `Job ${idx} - ${raw||'Untitled'}`.replace(/[:\\/?*\[\]]/g,' ').slice(0,31).trim();
      let name = base, n = 2;
      while (usedNames[name]) { const suffix=` (${n++})`; name = base.slice(0,31-suffix.length)+suffix; }
      usedNames[name] = true; return name;
    };

    jobStats.forEach((js, idx)=>{
      const ws = wb.addWorksheet(safeSheetName(js.job.title, idx+1), {views:[{showGridLines:false}]});
      // Title
      ws.mergeCells('A1:F1');
      ws.getCell('A1').value = js.job.title;
      ws.getCell('A1').font = { bold:true, size:14, color:{argb:'FF1E6FBF'} };
      ws.getCell('A2').value = `Status: ${js.job.status}   |   Date: ${js.job.date||'—'}   |   Salary: ${js.job.salary||'—'}`;
      ws.getCell('A2').font = { size:10, color:{argb:'FF64748B'} };
      ws.getCell('A3').value = `Open Positions: ${js.positionsTotal}   |   Target CVs: ${js.positionsTotal*4}   |   Total CVs: ${js.total}`;
      ws.getCell('A3').font = { size:10, color:{argb:'FF64748B'} };

      // Locations
      let cur = 5;
      if ((js.job.positions||[]).length){
        ws.getCell(`A${cur}`).value = 'Positions by Location'; ws.getCell(`A${cur}`).font={bold:true,size:11}; cur++;
        const lh = ws.getRow(cur); lh.values=['Location','Count']; styleHeaderRow(lh); cur++;
        js.job.positions.forEach((p,i)=>{ const r=ws.getRow(cur); r.values=[p.location||'—', Number(p.count||0)]; zebra(r,i); cur++; });
        cur++;
      }

      // Stage breakdown
      ws.getCell(`A${cur}`).value = 'Candidate Stage Breakdown'; ws.getCell(`A${cur}`).font={bold:true,size:11}; cur++;
      const sh = ws.getRow(cur); sh.values=['Stage','Count']; styleHeaderRow(sh); cur++;
      STAGES.forEach((s,i)=>{ const r=ws.getRow(cur); r.values=[s, js.byStage[s]]; zebra(r,i); cur++; });
      const tr=ws.getRow(cur); tr.values=['Total', js.total]; tr.eachCell(c=>{c.font={bold:true};c.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFEFF6FF'}};c.border=thinBorder;}); cur+=2;

      // Full candidate details table
      ws.getCell(`A${cur}`).value = 'Candidate Details'; ws.getCell(`A${cur}`).font={bold:true,size:11}; cur++;
      const ch = ws.getRow(cur);
      ch.values=['Candidate','Designation','Organisation','Status','Region','Experience','Current CTC','Expected CTC','Notice','Date Added'];
      styleHeaderRow(ch); cur++;
      if (js.cands.length){
        js.cands.forEach((c,i)=>{
          const r=ws.getRow(cur);
          r.values=[
            c.name||'—', c.designation||'—', c.org||'—', c.status||'—',
            (c.regions||[c.region]).filter(Boolean).join(', ')||'—',
            c.experience||'—', c.ctc_fixed||'—', c.expected_ctc||'—', c.notice||'—', c.date||'—'
          ];
          zebra(r,i); cur++;
        });
      } else {
        ws.getCell(`A${cur}`).value='No candidates yet';
        ws.getCell(`A${cur}`).font={italic:true,color:{argb:'FF94A3B8'}};
      }
      ws.columns.forEach((col,i)=>{ col.width = i===0?24:16; });
    });

    res.setHeader('Content-Disposition',`attachment; filename="${client.name.replace(/[^a-z0-9]/gi,'_')}_report.xlsx"`);
    res.setHeader('Content-Type','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    await wb.xlsx.write(res); res.end();
  } catch(e) { res.status(500).json({error:'Export failed: '+e.message}); }
});

module.exports = router;
