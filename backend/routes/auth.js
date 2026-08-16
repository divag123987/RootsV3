const express = require('express');
const bcrypt  = require('bcryptjs');
const { db }  = require('../db/database');
const { requireAuth } = require('../middleware/auth');
const router  = express.Router();

router.post('/login', (req, res) => {
  const { email, password } = req.body;
  if (!email||!password) return res.status(400).json({ error:'Email and password required' });
  const user = db.getUserByEmail(email);
  if (!user||!user.is_active||!bcrypt.compareSync(password, user.password))
    return res.status(401).json({ error:'Invalid email or password' });
  db.touchLogin(user.id);
  req.session.userId   = user.id;
  req.session.email    = user.email;
  req.session.fullName = user.full_name;
  req.session.role     = user.role;
  res.json({ success:true, user:{ id:user.id, email:user.email, fullName:user.full_name, role:user.role } });
});

router.post('/logout', (req, res) => { req.session.destroy(() => res.json({ success:true })); });

router.get('/me', requireAuth, (req, res) => {
  res.json({ id:req.session.userId, email:req.session.email, fullName:req.session.fullName, role:req.session.role });
});

// Verify super admin password for panel access
router.post('/verify-super', requireAuth, (req, res) => {
  const { password } = req.body;
  const SUPER_PASS = process.env.SUPER_ADMIN_PASSWORD || 'DShree@123';
  if (password === SUPER_PASS) {
    req.session.superVerified = true;
    return res.json({ success:true });
  }
  res.status(401).json({ error:'Incorrect password' });
});

module.exports = router;
