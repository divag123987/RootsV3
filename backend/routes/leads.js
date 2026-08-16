const express = require('express');
const multer  = require('multer');
const { db }  = require('../db/database');
const { requireAuth } = require('../middleware/auth');
const router  = express.Router();
const upload  = multer({ storage: multer.memoryStorage(), limits:{fileSize:5*1024*1024} });
router.use(requireAuth);

const INDUSTRIES = ['Technology','Finance','Healthcare','Manufacturing','Retail','Education','Real Estate','Consulting','FMCG','Logistics','Media','Legal','Hospitality','Automotive','Other'];
const LEAD_STATUSES = ['No Call','In Conversation','Meeting Completed / Proposal Sent','Converted & First Job','Future Closure','Rejected / Lost'];

// Normalize a phone number for duplicate detection: keep last 10 digits (ignores +91, spaces, dashes, country codes)
function normalizePhone(p){
  const digits = String(p||'').replace(/\D/g,'');
  if (!digits) return '';
  return digits.length > 10 ? digits.slice(-10) : digits;
}

router.get('/industries', (req,res) => res.json(INDUSTRIES));

// ── SALES PITCHES ──────────────────────────────────────────────
router.get('/pitches', (req,res) => res.json(db.getPitches()));
router.post('/pitches', (req,res) => {
  const { title, body } = req.body;
  if(!title) return res.status(400).json({error:'Pitch title is required'});
  res.status(201).json(db.createPitch({ ...req.body,
    created_by:req.session.userId, created_by_name:req.session.fullName }));
});
router.put('/pitches/:id', (req,res) => {
  const p = db.updatePitch(Number(req.params.id), req.body);
  if(!p) return res.status(404).json({error:'Pitch not found'});
  res.json(p);
});
router.delete('/pitches/:id', (req,res) => { db.deletePitch(Number(req.params.id)); res.json({success:true}); });
router.get('/statuses',   (req,res) => res.json(LEAD_STATUSES));
router.get('/', (req,res) => {
  const role = req.session.role;
  const uid = req.session.userId;
  let leads = db.getLeads();
  // Junior lead generators see only leads assigned to them (as lead gen or sales POC)
  if (role === 'junior_lead_generator') {
    leads = leads.filter(l => l.lead_gen_id === uid || l.sales_poc_id === uid);
  }
  // Account managers see leads where they are the sales POC
  if (role === 'account_manager') {
    leads = leads.filter(l => l.sales_poc_id === uid);
  }
  res.json(leads);
});

// Create lead — auto-assign creator (if lead gen) + optional sales POC
router.post('/', (req,res) => {
  const { company_name, contact_name, contact_phone, industry, date, status, linkedin } = req.body;
  if (!company_name||!contact_name) return res.status(400).json({error:'Company name and contact required'});

  // Duplicate prevention by phone number
  const normPhone = normalizePhone(contact_phone);
  if (normPhone) {
    const dup = db.getLeads().find(l => normalizePhone(l.contact_phone) === normPhone);
    if (dup) return res.status(409).json({error:`A lead with this phone number already exists: "${dup.company_name}" (${dup.contact_name}).`});
  }

  const creatorRole = req.session.role;
  const isLeadGen = ['junior_lead_generator','senior_lead_generator'].includes(creatorRole);

  const lead = db.createLead({
    ...req.body,
    // Auto-assign the creating lead generator
    lead_gen_id: req.body.lead_gen_id || (isLeadGen ? req.session.userId : null),
    lead_gen_name: req.body.lead_gen_name || (isLeadGen ? req.session.fullName : ''),
    sales_poc_id: req.body.sales_poc_id || null,
    sales_poc_name: req.body.sales_poc_name || '',
    created_by:req.session.userId, created_by_name:req.session.fullName
  });

  // Activity log: assignment
  if (lead.lead_gen_name || lead.sales_poc_name) {
    db.createLeadLog({ lead_id:lead.id, log_type:'assigned',
      note:`Assigned — Lead Gen: ${lead.lead_gen_name||'—'}, Sales POC: ${lead.sales_poc_name||'—'}`,
      created_by:req.session.userId, created_by_name:req.session.fullName, is_status_change:false });
  }
  res.status(201).json(lead);
});

router.put('/:id', (req,res) => {
  const id=Number(req.params.id); const prev=db.getLeadById(id);
  if (!prev) return res.status(404).json({error:'Not found'});

  const updated = db.updateLead(id, { ...req.body, _changed_by:req.session.userId, _changed_by_name:req.session.fullName });

  // Assignment change log
  if ((req.body.lead_gen_id!==undefined && req.body.lead_gen_id!==prev.lead_gen_id) ||
      (req.body.sales_poc_id!==undefined && req.body.sales_poc_id!==prev.sales_poc_id)) {
    db.createLeadLog({ lead_id:id, log_type:'assigned',
      note:`Assignment updated — Lead Gen: ${updated.lead_gen_name||'—'}, Sales POC: ${updated.sales_poc_name||'—'}`,
      created_by:req.session.userId, created_by_name:req.session.fullName, is_status_change:false });
  }
  res.json(updated);
});

// Toggle / set a lead's priority flag (pins it to the Priority Leads tab)
router.post('/:id/priority', (req,res) => {
  const id=Number(req.params.id); const lead=db.getLeadById(id);
  if (!lead) return res.status(404).json({error:'Not found'});
  const flag = req.body.is_priority===undefined ? !lead.is_priority : !!req.body.is_priority;
  const updated = db.updateLead(id, { is_priority: flag });
  res.json({ success:true, is_priority: updated.is_priority });
});
router.delete('/:id', (req,res) => { db.deleteLead(Number(req.params.id)); res.json({success:true}); });

// ── LOGS ──────────────────────────────────────────────────────
router.get('/:id/logs', (req,res) => {
  res.json(db.getLeadLogs(req.params.id).sort((a,b)=>new Date(b.created_at)-new Date(a.created_at)));
});
router.post('/:id/logs', (req,res) => {
  const { note, log_type, reminder_date } = req.body;
  if (!note && log_type!=='reminder') return res.status(400).json({error:'Note required'});
  // Reminder must be a future date
  if (log_type==='reminder') {
    if (!reminder_date) return res.status(400).json({error:'Reminder date required'});
    const today = new Date(); today.setHours(0,0,0,0);
    const rd = new Date(reminder_date); rd.setHours(0,0,0,0);
    if (rd <= today) return res.status(400).json({error:'Reminder date must be in the future'});
  }
  res.status(201).json(db.createLeadLog({
    lead_id:Number(req.params.id), note:note||`Reminder set for ${reminder_date}`, log_type:log_type||'note',
    reminder_date: reminder_date||null, reminder_done:false,
    created_by:req.session.userId, created_by_name:req.session.fullName, is_status_change:false
  }));
});
router.delete('/logs/:logId', (req,res) => { db.deleteLeadLog(Number(req.params.logId)); res.json({success:true}); });

// ── BULK UPLOAD (CSV) — Senior Lead Gen + Admin only ─────────
router.get('/bulk-template', async (req,res) => {
  try {
    const ExcelJS = require('exceljs');
    const today = new Date().toISOString().split('T')[0];
    const wb = new ExcelJS.Workbook(); wb.creator='JobQlick RPO';

    const ws = wb.addWorksheet('Leads');
    ws.columns = [
      {header:'Company Name',key:'company',width:26},
      {header:'Industry',key:'industry',width:18},
      {header:'Date',key:'date',width:14},
      {header:'Status',key:'status',width:28},
      {header:'LinkedIn',key:'linkedin',width:34},
      {header:'Contact Name',key:'contact',width:20},
      {header:'Contact Email',key:'email',width:26},
      {header:'Contact Phone',key:'phone',width:18},
    ];
    ws.getRow(1).eachCell(cell=>{cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFEA580C'}};cell.font={color:{argb:'FFFFFFFF'},bold:true};});

    // Sample row
    ws.addRow({company:'Acme Corp',industry:'Technology',date:today,status:'No Call',
      linkedin:'https://linkedin.com/company/acme',contact:'John Doe',email:'john@acme.com',phone:'9876543210'});

    // Data-validation dropdowns for Industry (col B) and Status (col D), rows 2–500
    for (let r=2; r<=500; r++) {
      ws.getCell(`B${r}`).dataValidation = {
        type:'list', allowBlank:false, formulae:[`"${INDUSTRIES.join(',')}"`],
        showErrorMessage:true, errorTitle:'Invalid Industry', error:'Pick an industry from the list.'
      };
      ws.getCell(`D${r}`).dataValidation = {
        type:'list', allowBlank:false, formulae:[`"${LEAD_STATUSES.join(',')}"`],
        showErrorMessage:true, errorTitle:'Invalid Status', error:'Pick a status from the list.'
      };
    }

    // Reference sheet listing allowed values (also helps if the inline list is too long for some Excel versions)
    const ref = wb.addWorksheet('Allowed Values');
    ref.getCell('A1').value='Industries'; ref.getCell('A1').font={bold:true};
    INDUSTRIES.forEach((v,i)=>ref.getCell(`A${i+2}`).value=v);
    ref.getCell('C1').value='Statuses'; ref.getCell('C1').font={bold:true};
    LEAD_STATUSES.forEach((v,i)=>ref.getCell(`C${i+2}`).value=v);
    ref.getColumn('A').width=20; ref.getColumn('C').width=32;
    ref.getCell('E1').value='Note'; ref.getCell('E1').font={bold:true};
    ref.getCell('E2').value='All fields mandatory. Uploaded leads stay UNASSIGNED until a Lead Gen + Sales POC is assigned.';
    ref.getColumn('E').width=60;

    res.setHeader('Content-Disposition','attachment; filename="leads_bulk_template.xlsx"');
    res.setHeader('Content-Type','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    await wb.xlsx.write(res); res.end();
  } catch(e) { if(!res.headersSent) res.status(500).json({error:'Template failed: '+e.message}); }
});

router.post('/bulk-upload', upload.single('file'), async (req,res) => {
  // Only senior lead generators (and super admin) can bulk upload
  if (!['senior_lead_generator','super_admin'].includes(req.session.role))
    return res.status(403).json({error:'Only Senior Lead Generators can bulk upload leads'});
  if (!req.file) return res.status(400).json({error:'No file uploaded'});
  try {
    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(req.file.buffer);
    const ws = wb.getWorksheet('Leads') || wb.worksheets[0];
    if (!ws) return res.status(400).json({error:'No worksheet found'});

    // Map headers from row 1
    const headerMap = {};
    ws.getRow(1).eachCell((cell,col)=>{ headerMap[String(cell.value||'').trim().toLowerCase().replace(/\s+/g,'_')] = col; });
    const cellVal = (row,key) => {
      const col = headerMap[key]; if(!col) return '';
      const v = row.getCell(col).value;
      if (v==null) return '';
      if (typeof v==='object' && v.text) return String(v.text).trim(); // rich text / hyperlink
      if (v instanceof Date) return v.toISOString().split('T')[0];
      return String(v).trim();
    };

    // Existing phone numbers for duplicate detection
    const existingPhones = new Set(db.getLeads().map(l=>normalizePhone(l.contact_phone)).filter(Boolean));

    const results = { added:0, skipped:0, duplicates:0, errors:[] };
    const seenInFile = new Set();
    for (let r=2; r<=ws.rowCount; r++) {
      const row = ws.getRow(r);
      const company_name = cellVal(row,'company_name');
      const contact_name = cellVal(row,'contact_name');
      const contact_phone = cellVal(row,'contact_phone');
      if (!company_name && !contact_name && !contact_phone) continue; // blank row
      if (!company_name || !contact_name) { results.skipped++; continue; }
      const normPhone = normalizePhone(contact_phone);
      // Duplicate check by phone (against DB and within the file)
      if (normPhone && (existingPhones.has(normPhone) || seenInFile.has(normPhone))) { results.duplicates++; continue; }
      try {
        db.createLead({
          company_name, contact_name,
          contact_email: cellVal(row,'contact_email'), contact_phone,
          industry: cellVal(row,'industry')||'Other', linkedin: cellVal(row,'linkedin'),
          date: cellVal(row,'date') || new Date().toISOString().split('T')[0],
          status: LEAD_STATUSES.includes(cellVal(row,'status')) ? cellVal(row,'status') : 'No Call',
          lead_gen_id:null, lead_gen_name:'', sales_poc_id:null, sales_poc_name:'',
          secondary_contacts: [],
          created_by: req.session.userId, created_by_name: req.session.fullName
        });
        if (normPhone) { existingPhones.add(normPhone); seenInFile.add(normPhone); }
        results.added++;
      } catch(e) { results.errors.push(`Row ${r}: ${e.message}`); }
    }
    res.json(results);
  } catch(e) { res.status(500).json({error:'Bulk upload failed: '+e.message}); }
});

// ── EXPORT CSV ───────────────────────────────────────────────
router.post('/export', async (req,res) => {
  try {
    const ExcelJS = require('exceljs');
    const { ids } = req.body;
    const all = db.getLeads();
    const leads = ids&&ids.length ? all.filter(l=>ids.includes(l.id)) : all;

    const wb = new ExcelJS.Workbook(); wb.creator='JobQlick RPO';
    const ws = wb.addWorksheet('Leads',{views:[{freezeRows:1}]});
    ws.columns = [
      {header:'Company Name',key:'company',width:26},{header:'Industry',key:'industry',width:16},
      {header:'Status',key:'status',width:26},{header:'Date',key:'date',width:14},
      {header:'Method',key:'method',width:14},{header:'Method Date',key:'methoddate',width:14},
      {header:'Primary Contact',key:'contact',width:20},{header:'Contact Email',key:'email',width:26},
      {header:'Contact Phone',key:'phone',width:18},{header:'LinkedIn',key:'linkedin',width:30},
      {header:'Lead Gen',key:'leadgen',width:18},{header:'Sales POC',key:'salespoc',width:18},
      {header:'Comment',key:'comment',width:40},{header:'Priority',key:'priority',width:10},
      {header:'Created By',key:'createdby',width:18},{header:'Created At',key:'createdat',width:14},
    ];
    ws.getRow(1).eachCell(cell=>{cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFEA580C'}};cell.font={color:{argb:'FFFFFFFF'},bold:true};});
    leads.forEach((l,i)=>{
      const row=ws.addRow({company:l.company_name,industry:l.industry||'',status:l.status,date:l.date||'',
        method:l.method||'',methoddate:l.method_date||'',
        contact:l.contact_name,email:l.contact_email||'',phone:l.contact_phone||'',linkedin:l.linkedin||'',
        leadgen:l.lead_gen_name||'',salespoc:l.sales_poc_name||'',
        comment:l.comment||'',priority:l.is_priority?'Yes':'',
        createdby:l.created_by_name||'',
        createdat:(l.created_at||'').split('T')[0]});
      if(i%2===1) row.eachCell(cell=>{cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFFFF7ED'}};});
    });
    res.setHeader('Content-Disposition','attachment; filename="leads_export.xlsx"');
    res.setHeader('Content-Type','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    await wb.xlsx.write(res); res.end();
  } catch(e) { if(!res.headersSent) res.status(500).json({error:'Export failed: '+e.message}); }
});

// ── BULK OPERATIONS ──────────────────────────────────────────
router.post('/bulk-status', (req,res) => {
  const { ids, status } = req.body;
  if (!Array.isArray(ids) || !ids.length) return res.status(400).json({error:'No leads selected'});
  if (!LEAD_STATUSES.includes(status)) return res.status(400).json({error:'Invalid status'});
  let updated = 0;
  ids.forEach(id => {
    if (db.getLeadById(Number(id))) {
      db.updateLead(Number(id), { status, _changed_by:req.session.userId, _changed_by_name:req.session.fullName });
      updated++;
    }
  });
  res.json({ success:true, updated });
});

router.post('/bulk-delete', (req,res) => {
  const { ids } = req.body;
  if (!Array.isArray(ids) || !ids.length) return res.status(400).json({error:'No leads selected'});
  let deleted = 0;
  ids.forEach(id => { db.deleteLead(Number(id)); deleted++; });
  res.json({ success:true, deleted });
});

router.post('/bulk-assign', (req,res) => {
  const { ids, lead_gen_id, lead_gen_name, sales_poc_id, sales_poc_name } = req.body;
  if (!Array.isArray(ids) || !ids.length) return res.status(400).json({error:'No leads selected'});
  if (!lead_gen_id && !sales_poc_id) return res.status(400).json({error:'Provide a Lead Generator or Sales POC'});
  let updated = 0;
  ids.forEach(id => {
    const lead = db.getLeadById(Number(id));
    if (!lead) return;
    const patch = {};
    // Only set when provided — never clear an existing assignment (reassign only)
    if (lead_gen_id) { patch.lead_gen_id = Number(lead_gen_id); patch.lead_gen_name = lead_gen_name||''; }
    if (sales_poc_id) { patch.sales_poc_id = Number(sales_poc_id); patch.sales_poc_name = sales_poc_name||''; }
    db.updateLead(Number(id), patch);
    db.createLeadLog({ lead_id:Number(id), log_type:'assigned',
      note:`Reassigned — ${lead_gen_id?`Lead Gen: ${lead_gen_name}`:''}${lead_gen_id&&sales_poc_id?', ':''}${sales_poc_id?`Sales POC: ${sales_poc_name}`:''}`,
      created_by:req.session.userId, created_by_name:req.session.fullName, is_status_change:false });
    updated++;
  });
  res.json({ success:true, updated });
});

// Single lead by id — registered last so specific string routes (bulk-template, export) take priority
router.get('/:id', (req,res) => { const l=db.getLeadById(Number(req.params.id)); l?res.json(l):res.status(404).json({error:'Not found'}); });

module.exports = router;
