const LEGACY_ROLES = { sales:'account_manager', recruitment:'junior_recruiter', lead_generator:'junior_lead_generator' };
function normalizeSessionRole(req){ if(req.session && LEGACY_ROLES[req.session.role]) req.session.role = LEGACY_ROLES[req.session.role]; }
function requireAuth(req, res, next) {
  if (req.session && req.session.userId) return next();
  return res.status(401).json({ error: 'Not authenticated' });
}
function requireSuperAdmin(req, res, next) {
  if (req.session && req.session.role === 'super_admin') return next();
  return res.status(403).json({ error: 'Super admin access required' });
}
function requireAdminOrAbove(req, res, next) {
  if (req.session && ['super_admin','admin'].includes(req.session.role)) return next();
  return res.status(403).json({ error: 'Admin access required' });
}
module.exports = { normalizeSessionRole, requireAuth, requireSuperAdmin, requireAdminOrAbove };
