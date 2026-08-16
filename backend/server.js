require('dotenv').config();
const express = require('express');
const session = require('express-session');
const helmet  = require('helmet');
const morgan  = require('morgan');
const path    = require('path');
const { initDb } = require('./db/database');

const app  = express();
const PORT = process.env.PORT || 3000;

initDb();

app.use(helmet({ contentSecurityPolicy:false }));
app.use(morgan('dev'));
app.use(express.json());
app.use(express.urlencoded({ extended:true }));

app.use(session({
  secret: process.env.SESSION_SECRET || 'jobqlick_v2_secret_2024',
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly:true, maxAge:1000*60*60*24*7 }
}));

// Map legacy role keys to the new role model on every request
app.use((req,res,next)=>{ const L={sales:'account_manager',recruitment:'junior_recruiter',lead_generator:'junior_lead_generator'};
  if(req.session && L[req.session.role]) req.session.role = L[req.session.role]; next(); });

app.use('/api/auth',       require('./routes/auth'));
app.use('/api/dashboard',  require('./routes/dashboard'));
app.use('/api/admin',      require('./routes/admin'));
app.use('/api/clients',    require('./routes/clients'));
app.use('/api/jobs',       require('./routes/jobs'));
app.use('/api/candidates', require('./routes/candidates'));
app.use('/api/leads',      require('./routes/leads'));

const FRONTEND = path.join(__dirname,'..','frontend','public');
app.use(express.static(FRONTEND));
app.get('*', (req,res) => res.sendFile(path.join(FRONTEND,'index.html')));

app.use((err,req,res,next) => { console.error(err.stack); res.status(500).json({error:'Server error'}); });

app.listen(PORT, () => {
  console.log(`\nJobqlick RPO v2 running → http://localhost:${PORT}`);
  console.log(`Login: divyansh@jobqlick.com / DShree@123\n`);
});
